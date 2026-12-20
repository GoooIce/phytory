import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WORKBENCH_PANEL_ID, createHostBridge } from './client-src/host-bridge.mjs'
import {
  NARROW_DESKTOP_MAX_WIDTH,
  PHYTORY_LOCALE_KEY,
  TREE_WATERMARK_BASE,
  UNGROUPED_WORKSPACE_KEY,
  WORKBENCH_LOCALE_DICTS,
  applyHostPhytoryTheme,
  computeResponsiveSidebarTransition,
  cwdMatchesWorkspace,
  deriveWorkspaceTreeGroups,
  extractArchiveActivity,
  formatActivityLabel,
  formatSidebarUntitledSessionMeta,
  formatWorkbenchText,
  isNarrowDesktopViewport,
  isSidebarSystemPath,
  normalizePhytoryTheme,
  rebrandUpstreamLocaleDicts,
  resolveActiveSessionModeId,
  resolveSessionTimeBucket,
  sessionRowActive,
  shouldHideForStageFullscreen,
  tWorkbench,
  workspaceDisplayTitle,
} from './client-src/sidebar-shell.mjs'
import {
  clientCssText,
  findAll,
  findOne,
  hasClass,
  isHiddenInTree,
  mountSidebarDirect,
  textOf,
} from './client-test-helpers.mjs'

test('sidebar-shell pure helpers: 3-theme sync, Stage Fullscreen hide predicate, workspace filtering, archive activity, locale rebrand', () => {
  assert.equal(normalizePhytoryTheme('precision-dark'), 'precision-dark')
  assert.equal(normalizePhytoryTheme('command-dark'), 'command-dark')
  assert.equal(normalizePhytoryTheme('unknown-theme'), 'archival-light')

  const attrs = { html: new Map(), body: new Map() }
  const themeCalls = []
  const fakeDoc = {
    documentElement: { setAttribute: (k, v) => attrs.html.set(k, v) },
    body: { setAttribute: (k, v) => attrs.body.set(k, v), removeAttribute: (k) => attrs.body.delete(k) },
  }
  applyHostPhytoryTheme('command-dark', {
    doc: fakeDoc,
    getThemeService: () => ({ getTheme: () => ({ active: { colorScheme: 'light' } }), setTheme: (s) => themeCalls.push(s) }),
  })
  assert.equal(attrs.html.get('data-phytory-theme'), 'command-dark')
  assert.equal(attrs.body.get('data-phytory-theme'), 'command-dark')
  assert.deepEqual(themeCalls, ['dark'])

  applyHostPhytoryTheme('precision-dark', { doc: fakeDoc, getThemeService: () => null })
  assert.equal(attrs.body.has('data-ds-dark-theme'), true)
  applyHostPhytoryTheme('archival-light', { doc: fakeDoc, getThemeService: () => null })
  assert.equal(attrs.body.has('data-ds-dark-theme'), false)

  assert.equal(shouldHideForStageFullscreen({ route: 'session', stageFullscreen: true }), true)
  assert.equal(shouldHideForStageFullscreen({ route: 'session', stageFullscreen: false }), false)
  assert.equal(shouldHideForStageFullscreen({ route: 'atlas-viewer', stageFullscreen: true }), false)
  assert.equal(shouldHideForStageFullscreen({ route: 'canvas', stageFullscreen: true }), false)
  assert.equal(shouldHideForStageFullscreen({ route: 'aux', stageFullscreen: true }), false)

  assert.equal(cwdMatchesWorkspace('/tmp/ws-1/sub', '/tmp/ws-1/'), true)
  assert.equal(cwdMatchesWorkspace('/tmp/ws-10/sub', '/tmp/ws-1'), false)

  const now = 1_700_000_000_000
  assert.equal(resolveSessionTimeBucket(now - 1000, now), '今天')
  assert.equal(resolveSessionTimeBucket(now - 36 * 3600 * 1000, now), '昨天')
  assert.equal(resolveSessionTimeBucket(0, now), '更早')

  assert.deepEqual(
    extractArchiveActivity({ name: 'WorkspaceArchiveError', rpcError: { code: 'workspace/session-active', details: { activity: ['job-1'] } } }),
    ['job-1'],
  )
  assert.equal(formatActivityLabel({ label: '索引构建' }), '索引构建')

  const upstreamDicts = new Map([
    ['pluginManager', new Map([
      ['zh', { safety: '来源不明的插件可能损坏 DeepSeek Harness。' }],
      ['en', { safety: 'Untrusted plugins can damage DeepSeek Harness.' }],
    ])],
  ])
  let published = 0
  const changed = rebrandUpstreamLocaleDicts({
    dicts: upstreamDicts,
    snapshot: { active: 'zh' },
    publish: () => { published += 1 },
  })
  assert.equal(changed, true)
  assert.equal(published, 1)
  assert.equal(upstreamDicts.get('pluginManager').get('zh').safety, '来源不明的插件可能损坏 禾络（Phytory）。')
  assert.equal(upstreamDicts.get('pluginManager').get('en').safety, 'Untrusted plugins can damage Phytory.')

  assert.equal(TREE_WATERMARK_BASE, 5)
  assert.equal(UNGROUPED_WORKSPACE_KEY, '')
  assert.equal(workspaceDisplayTitle('default-workspace', '默认工作区'), '默认工作区')
  assert.equal(workspaceDisplayTitle('default-workspace', 'Default Workspace'), 'Default Workspace')
  assert.equal(workspaceDisplayTitle('水稻耐盐课题', '默认工作区'), '水稻耐盐课题')

  // Pure Workspace Group Tree derivation:
  // - localizes default-workspace
  // - puts canvases above sessions with 5-item default watermark per subgroup
  // - auto-raises watermark for active canvas, running/active session, or search matches
  // - moves unbound AND orphaned (deleted-workspace) canvases + sessions into bottom Ungrouped
  const manyCanvases = Array.from({ length: 8 }, (_, i) => ({
    id: `c${i + 1}`,
    name: `Canvas ${i + 1}`,
    archived: false,
    workspaceId: 'ws-default',
  }))
  const manySessionsIds = Array.from({ length: 8 }, (_, i) => `s${i + 1}`)
  const manySessionsById = Object.fromEntries(
    manySessionsIds.map((id, i) => [id, { id, title: `Session ${i + 1}`, updatedAt: 1000 - i * 10, cwd: '/ws/default-workspace' }]),
  )
  const tree = deriveWorkspaceTreeGroups({
    workspaces: [
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/ws/default-workspace', sessionIds: manySessionsIds },
      { workspaceId: 'ws-empty', title: 'Empty Lab', path: '/ws/empty', sessionIds: [] },
    ],
    projects: [
      ...manyCanvases,
      { id: 'c-deleted-ws', name: 'Orphaned Canvas', archived: false, workspaceId: 'ws-removed' },
      { id: 'c-legacy', name: 'Legacy Unbound', archived: false, workspaceId: null },
      { id: 'c-sentinel', name: 'Sentinel Unbound', archived: false, workspaceId: '__unbound__' },
      { id: 'c-arch', name: 'Archived Canvas', archived: true, workspaceId: 'ws-default' },
    ],
    sessions: {
      ids: [...manySessionsIds, 's-orphan', 's-sub'],
      byId: {
        ...manySessionsById,
        's-orphan': { id: 's-orphan', title: 'Orphan Session', updatedAt: 900, cwd: '/ws/removed' },
        's-sub': { id: 's-sub', title: 'Subagent', origin: 'subagent', updatedAt: 999, cwd: '/ws/default-workspace' },
      },
    },
    associations: { status: 'ready', items: [] },
    activeProjectId: 'c7',
    route: 'canvas',
    isWorkbenchActive: true,
    sessionActivities: { s6: 'running' },
    localizedDefaultWorkspaceTitle: '默认工作区',
    ungroupedTitle: '未分组',
  })

  assert.deepEqual(tree.groups.map(g => g.key), ['ws-default', 'ws-empty', UNGROUPED_WORKSPACE_KEY])
  const defGroup = tree.groups[0]
  assert.equal(defGroup.title, '默认工作区')
  assert.equal(defGroup.expanded, true)
  // Active canvas c7 raises canvas watermark from 5 to 7 -> 1 hidden
  assert.deepEqual(defGroup.visibleCanvases.map(c => c.id), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'])
  assert.equal(defGroup.hiddenCanvasCount, 1)
  assert.deepEqual(defGroup.archivedCanvases.map(c => c.id), ['c-arch'])
  // Running session s6 raises session watermark from 5 to 6 -> 2 hidden
  assert.deepEqual(defGroup.visibleSessions.map(s => s.id), ['s1', 's2', 's3', 's4', 's5', 's6'])
  assert.equal(defGroup.hiddenSessionCount, 2)

  const emptyGroup = tree.groups[1]
  assert.equal(emptyGroup.canvases.length, 0)
  assert.equal(emptyGroup.sessions.length, 0)

  const ungrouped = tree.groups[2]
  assert.equal(ungrouped.isUngrouped, true)
  assert.equal(ungrouped.title, '未分组')
  assert.deepEqual(ungrouped.canvases.map(c => c.id), ['c-deleted-ws', 'c-legacy', 'c-sentinel'])
  assert.deepEqual(ungrouped.sessions.map(s => s.id), ['s-orphan'])

  // Search auto-raises watermark and hides non-matching groups
  const searched = deriveWorkspaceTreeGroups({
    workspaces: [
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/ws/default-workspace', sessionIds: manySessionsIds },
      { workspaceId: 'ws-empty', title: 'Empty Lab', path: '/ws/empty', sessionIds: [] },
    ],
    projects: manyCanvases,
    sessions: { ids: manySessionsIds, byId: manySessionsById },
    searchQuery: 'Canvas 8',
    associations: { status: 'ready', items: [] },
    localizedDefaultWorkspaceTitle: '默认工作区',
    ungroupedTitle: '未分组',
  })
  assert.deepEqual(searched.groups.map(g => g.key), ['ws-default'])
  assert.deepEqual(searched.groups[0].visibleCanvases.map(c => c.id), ['c8'])
  assert.equal(searched.groups[0].hiddenCanvasCount, 0)
  assert.equal(searched.groups[0].visibleSessions.length, 0)
})

test('entry removes blocking welcome-notice onboarding, keeps single-layer model connection onboarding, rebrands hero mark/title/upstream locale, and removes .dsh-td-sidebar-home', async t => {
  const upstreamDicts = new Map([
    ['pluginManager', new Map([
      ['zh', { installGuideSafety: '来源不明的插件可能损坏 DeepSeek Harness。' }],
      ['en', { installGuideSafety: 'Untrusted plugins can damage DeepSeek Harness.' }],
    ])],
  ])
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialTitle: 'DeepSeek Harness',
    upstreamDicts,
  })

  assert.equal(s.doc.title, 'Phytory 禾络')
  assert.ok(s.slotEntries.get('conversation.hero.brand.mark')?.some(e => e.options.priority === -100))
  const onboardingEntries = s.slotEntries.get('settings.onboarding') ?? []
  assert.equal(onboardingEntries.find(e => e.options.id === 'welcome-notice'), undefined, 'blocking PhytoryWelcomeNotice must not be registered')
  const modelOnboarding = onboardingEntries.find(e => e.options.id === 'deepseek-official')
  assert.ok(modelOnboarding && modelOnboarding.options.priority === -100, 'single-layer model connection onboarding must remain registered')
  const dicts = s.localeDicts.get('dsh-thoughtdag-workbench')
  assert.equal(dicts?.zh?.welcomeTitle, undefined)
  assert.equal(dicts?.zh?.welcomeBody, undefined)
  assert.equal(dicts?.en?.welcomeTitle, undefined)
  assert.equal(dicts?.en?.welcomeBody, undefined)
  assert.equal(clientCssText.includes('.dsh-td-welcome-dialog'), false)
  assert.equal(upstreamDicts.get('pluginManager').get('zh').installGuideSafety, '来源不明的插件可能损坏 禾络（Phytory）。')
  assert.equal(upstreamDicts.get('pluginManager').get('en').installGuideSafety, 'Untrusted plugins can damage Phytory.')
  assert.ok(s.publishCount >= 1)

  assert.equal(findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-home')), null)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)
  s.setCollapsed(true)
  assert.equal(findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-home')), null)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)
  assert.equal(clientCssText.includes('.dsh-td-sidebar-home'), false)
})

test('brand mark and wordmark act as sibling home button when in workbench or collapsed rail, and non-interactive identity when expanded on host panels (ADR-0025 §5)', async t => {
  const s = await mountSidebarDirect(t, { activePanel: WORKBENCH_PANEL_ID, collapsed: false, locale: 'zh' })
  const brandBar = findOne(s.tree(), n => hasClass(n, 'dsh-td-sidebar-brand'))
  const toggleBtn = findOne(brandBar, n => n.tag === 'button' && 'data-td-sidebar-toggle' in n.props)
  const brandBtn = findOne(brandBar, n => n.tag === 'button' && !('data-td-sidebar-toggle' in n.props))
  assert.ok(brandBar && toggleBtn && brandBtn)
  assert.equal(brandBtn.parent, brandBar)
  assert.equal(toggleBtn.parent, brandBar)

  const markImg = findOne(brandBtn, c => c.tag === 'img' && 'data-phytory-mark' in c.props)
  assert.ok(markImg && markImg.props.alt === 'Phytory 禾络' && !('title' in markImg.props))
  assert.equal(textOf(findOne(brandBtn, n => hasClass(n, 'dsh-td-sidebar-wordmark'))), 'Phytory禾络')
  assert.equal(brandBtn.props['aria-label'], '返回工作台')

  s.setLocale('en')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props['aria-label'], 'Back to workbench')
  s.setLocale('zh')

  brandBtn.props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel'),
    [{ kind: 'openCanvas' }, { kind: 'selectPanel', panelId: WORKBENCH_PANEL_ID }],
  )
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props['aria-current'], undefined, 'brand home button must not carry conflicting aria-current="page"')

  s.focusLog.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.collapsed, true)
  assert.ok(s.focusLog.length >= 1 && s.focusLog.every(el => 'data-td-sidebar-toggle' in el.props))

  // Collapsed rail on a host panel preserves Session Mode when clicking brand home (no openCanvas clobber)
  s.setWorkbenchMode({ route: 'session', sessionId: 'sess-1' })
  s.setActivePanel('host-settings')
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.collapsed, true)
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel' || c.kind === 'toggleSidebar'),
    [{ kind: 'selectPanel', panelId: WORKBENCH_PANEL_ID }],
  )

  const hero = await mountSidebarDirect(t, { mount: 'hero-mark' })
  assert.equal(findOne(hero.tree(), c => c.tag === 'img' && 'data-phytory-mark' in c.props).props.title, 'Phytory 禾络')
})

test('brand button error alert and single route-preserving return bar off-workbench behavior (ADR-0025 §5)', async t => {
  const errS = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    workbenchLoadMode: 'reject',
    workbenchError: new Error('workbench chunk offline'),
  })
  findOne(errS.tree(), n => 'data-td-sidebar-brand-home' in n.props).props.onClick()
  await errS.flush()
  assert.ok(findOne(errS.tree(), n => n.props?.role === 'alert' && textOf(n).includes('workbench chunk offline')))
  assert.deepEqual(errS.calls.filter(c => c.kind === 'selectPanel'), [])

  const s = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: false,
    locale: 'zh',
    initialMode: { route: 'session', sessionId: 'sess-1', workspaceId: 'ws-1', workspaceFilter: 'ws-1' },
  })
  const aside = s.tree()
  const brandBar = findOne(aside, n => hasClass(n, 'dsh-td-sidebar-brand'))
  assert.equal(findOne(brandBar, n => 'data-td-sidebar-brand-home' in n.props), null, 'expanded host panel must not duplicate clickable brand return button')
  const brandIdentity = findOne(brandBar, n => 'data-td-sidebar-brand-identity' in n.props)
  assert.ok(brandIdentity && brandIdentity.tag === 'div', 'brand row must render non-interactive identity div when expanded on a host panel')

  const brandIndex = aside.children.findIndex(n => hasClass(n, 'dsh-td-sidebar-brand'))
  const returnIndex = aside.children.findIndex(n => 'data-td-sidebar-return' in (n?.props ?? {}))
  assert.equal(returnIndex, brandIndex + 1)
  const returnBar = aside.children[returnIndex]
  assert.equal(textOf(returnBar), '返回工作台')
  assert.equal(findOne(returnBar, n => n.tag === 'kbd'), null)
  assert.equal(s.windowListeners.get('keydown')?.size ?? 0, 0)
  assert.equal(s.documentListeners.get('keydown')?.size ?? 0, 0)

  s.setLocale('en')
  assert.equal(textOf(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props)), 'Back to workbench')
  s.setLocale('zh')

  s.setCollapsed(true)
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)
  assert.ok(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props), 'collapsed rail must restore interactive brand return button')
  s.setCollapsed(false)
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-return' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.activePanel, WORKBENCH_PANEL_ID)
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openCanvas' || c.kind === 'selectPanel'),
    [{ kind: 'selectPanel', panelId: WORKBENCH_PANEL_ID }],
    'returning from host panel must preserve Session Mode instead of calling openCanvas',
  )
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)
  assert.ok(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props), 'brand button becomes interactive again once back on workbench panel')
})

test('simultaneous collapsible Canvas/Session sections, host-chat escape hatch, deferred hydration, and error guards', async t => {
  const now = Date.now()
  const s = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-alpha', title: '实验性能分析', path: '/tmp/ws-alpha', sessionIds: ['sess-1'] }],
    defaultWorkspaceId: 'ws-alpha',
    projects: [
      { id: 'proj-alpha', name: '延迟突增排查｜根因定位', archived: false, workspaceId: 'ws-alpha' },
      { id: 'proj-unbound', name: '本地吞吐基线｜未绑定', archived: false, workspaceId: null },
    ],
    sessions: {
      ids: ['sess-1'],
      byId: { 'sess-1': { id: 'sess-1', title: '批量查询延迟分析', updatedAt: now - 1000, cwd: '/tmp/ws-alpha' } },
    },
    associations: [
      { projectId: 'proj-alpha', projectName: '延迟突增排查｜根因定位', sessionId: 'sess-1', source: 'reference', lifecycle: 'active', associationState: 'recorded' },
    ],
  })

  assert.equal(findOne(s.tree(), n => 'data-td-browser-tab' in (n?.props ?? {})), null)
  const alphaGroup = findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-alpha')
  assert.ok(alphaGroup && findOne(alphaGroup, n => n.props?.['data-td-project'] === 'proj-alpha'))
  assert.ok(findOne(alphaGroup, n => n.props?.['data-td-session'] === 'sess-1'))
  const ungroupedGroup = findOne(s.tree(), n => 'data-td-ungrouped-group' in n.props)
  assert.ok(ungroupedGroup && findOne(ungroupedGroup, n => n.props?.['data-td-project'] === 'proj-unbound'))
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-session-canvas-linked'] === 'sess-1')), '关联画布')

  findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-1').props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'selectPanel' || c.kind === 'openSessionMode' || c.kind === 'openHostSession'),
    [
      { kind: 'selectPanel', panelId: WORKBENCH_PANEL_ID },
      { kind: 'openSessionMode', sessionId: 'sess-1', options: { workspaceId: 'ws-alpha' } },
    ],
  )

  s.calls.length = 0
  findOne(s.tree(), n => n.props?.['data-td-session-more'] === 'sess-1').props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-action'] === 'open-in-host'), null, 'session menu must omit open-in-host escape hatch')
  assert.equal(textOf(s.tree()).includes('打开原始会话'), false)
  assert.equal(textOf(s.tree()).includes('Open raw session'), false)
  findOne(s.tree(), n => n.props?.['data-td-session-more'] === 'sess-1').props.onClick()
  await s.flush()

  // Deferred hydration
  const deferred = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'deferred',
    sessions: { ids: ['sess-defer'], byId: { 'sess-defer': { id: 'sess-defer', title: '延迟加载会话', updatedAt: now } } },
  })
  findOne(deferred.tree(), n => n.props?.['data-td-session'] === 'sess-defer').props.onClick()
  await deferred.flush()
  assert.equal(deferred.activePanel, WORKBENCH_PANEL_ID)
  assert.deepEqual(deferred.calls.filter(c => c.kind === 'openSessionMode'), [])
  deferred.resolveWorkbench()
  await deferred.flush()
  assert.deepEqual(deferred.calls.filter(c => c.kind === 'openSessionMode'), [{ kind: 'openSessionMode', sessionId: 'sess-defer', options: {} }])

  // Error surface & guarded selectPanel failure
  const failed = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: false,
    workbenchLoadMode: 'reject',
    workbenchError: new Error('session chunk unreachable'),
    sessions: { ids: ['sess-err'], byId: { 'sess-err': { id: 'sess-err', title: '异常测试会话', updatedAt: now } } },
  })
  findOne(failed.tree(), n => n.props?.['data-td-session'] === 'sess-err').props.onClick()
  await failed.flush()
  assert.ok(findOne(failed.tree(), n => n.props?.role === 'alert' && textOf(n).includes('session chunk unreachable')))

  const noPanelMode = await mountSidebarDirect(t, { activePanel: WORKBENCH_PANEL_ID, collapsed: false, selectPanelThrows: true })
  findOne(noPanelMode.tree(), n => 'data-td-sidebar-brand-home' in n.props).props.onClick()
  await noPanelMode.flush()
  assert.deepEqual(noPanelMode.calls.filter(c => c.kind === 'openCanvas'), [{ kind: 'openCanvas' }])
  assert.equal(findOne(noPanelMode.tree(), n => n.tag === 'p' && n.props?.role === 'alert'), null)
})

test('workspace group tree replaces top Workspace Scope switcher: light layering, default-workspace localization, add workspace flow, header actions, canvas move, and ungrouped fallback (#298)', async t => {
  const now = Date.now()
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/Users/dev/default-workspace', sessionIds: ['s-1'] },
      { workspaceId: 'ws-bio', title: '水稻耐盐课题', path: '/Users/dev/ws-bio', sessionIds: ['s-2'] },
      { workspaceId: 'ws-canvas-only', title: '仅画布工作区', path: '/Users/dev/ws-canvas-only', sessionIds: [] },
      { workspaceId: 'ws-empty', title: '空工作区', path: '/Users/dev/ws-empty', sessionIds: [] },
    ],
    defaultWorkspaceId: 'ws-default',
    projects: [
      { id: 'c-1', name: '干旱画布', archived: false, workspaceId: 'ws-default' },
      { id: 'c-2', name: '对照画布', archived: false, workspaceId: 'ws-bio' },
      { id: 'c-only', name: '独立画布', archived: false, workspaceId: 'ws-canvas-only' },
      { id: 'c-legacy', name: '历史未绑定草稿', archived: false, workspaceId: null },
    ],
    sessions: {
      ids: ['s-1', 's-2', 's-cwd'],
      byId: {
        's-1': { id: 's-1', title: '干旱指标分析', updatedAt: now - 1000, cwd: '/Users/dev/default-workspace' },
        's-2': { id: 's-2', title: '对照实验记录', updatedAt: now - 2000, cwd: '/Users/dev/ws-bio' },
        's-cwd': { id: 's-cwd', title: '按路径匹配会话', updatedAt: now - 3000, cwd: '/Users/dev/ws-bio/subdir' },
      },
    },
    pinnedSessionIds: ['s-1'],
    createSession: async () => ({ sessionId: 's-new-1' }),
  })

  // 1. Top Workspace Switcher Popover and "All Workspaces" (全部工作区) are completely retired
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-switcher' in n.props), null, 'top Workspace Switcher must be removed')
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props), null)
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-popover' in n.props), null)
  assert.equal(textOf(s.tree()).includes('全部工作区'), false, '全部工作区 must be retired')

  // 2. Tree renders registered workspaces with default-workspace localized + bottom Ungrouped group
  const treeEl = findOne(s.tree(), n => 'data-td-workspace-tree' in n.props)
  assert.ok(treeEl && treeEl.props.role === 'tree')
  const groups = findAll(treeEl, n => 'data-td-workspace-group' in n.props)
  assert.deepEqual(
    groups.map(g => g.props['data-td-workspace-group']),
    ['ws-default', 'ws-bio', 'ws-canvas-only', 'ws-empty', ''],
  )
  assert.match(textOf(findOne(groups[0], n => 'data-td-workspace-toggle' in n.props)), /默认工作区/)
  assert.equal(textOf(groups[0]).includes('default-workspace'), false)
  assert.match(textOf(findOne(groups[4], n => 'data-td-workspace-toggle' in n.props)), /未分组/)

  // English localization switches default-workspace and Ungrouped immediately
  s.setLocale('en')
  await s.flush()
  const enGroups = findAll(s.tree(), n => 'data-td-workspace-group' in n.props)
  assert.match(textOf(findOne(enGroups[0], n => 'data-td-workspace-toggle' in n.props)), /Default Workspace/)
  assert.match(textOf(findOne(enGroups[4], n => 'data-td-workspace-toggle' in n.props)), /Ungrouped/)
  assert.equal(textOf(s.tree()).includes('All workspaces'), false)
  s.setLocale('zh')
  await s.flush()

  // 3. Light layering: canvases above sessions; empty categories omit subgroup heading and empty rows
  const bioGroup = findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-bio')
  const bioHeadings = findAll(bioGroup, n => 'data-td-subgroup-heading' in n.props)
  assert.deepEqual(bioHeadings.map(n => n.props['data-td-subgroup-heading']), ['canvases', 'sessions'])
  assert.ok(findOne(bioGroup, n => n.props?.['data-td-project'] === 'c-2'))
  assert.ok(findOne(bioGroup, n => n.props?.['data-td-session'] === 's-2'))
  assert.ok(findOne(bioGroup, n => n.props?.['data-td-session'] === 's-cwd'))

  const canvasOnlyGroup = findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-canvas-only')
  assert.deepEqual(
    findAll(canvasOnlyGroup, n => 'data-td-subgroup-heading' in n.props).map(n => n.props['data-td-subgroup-heading']),
    ['canvases'],
    'empty sessions category must omit its subgroup heading',
  )
  assert.equal(findOne(canvasOnlyGroup, n => 'data-td-sessions-empty' in n.props), null, 'empty sessions category must omit empty rows')

  const emptyGroup = findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-empty')
  assert.deepEqual(findAll(emptyGroup, n => 'data-td-subgroup-heading' in n.props), [], 'workspace with 0 canvases and 0 sessions omits both headings')
  assert.equal(findOne(emptyGroup, n => 'data-td-canvases-empty' in n.props), null)

  // 4. Collapsing and expanding a workspace group persists to storage
  const bioToggle = findOne(s.tree(), n => n.props?.['data-td-workspace-toggle'] === 'ws-bio')
  bioToggle.props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-workspace-toggle'] === 'ws-bio').props['aria-expanded'], 'false')
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-workspace-body'] === 'ws-bio'), null)
  findOne(s.tree(), n => n.props?.['data-td-workspace-toggle'] === 'ws-bio').props.onClick()
  await s.flush()
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-workspace-body'] === 'ws-bio'))

  // 5. Workspace header quick-create follows active mode (Canvas Mode -> new canvas; Session Mode -> new session)
  s.calls.length = 0
  findOne(s.tree(), n => n.props?.['data-td-workspace-quick-create'] === 'ws-bio').props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'createProject' && c.options?.workspaceId === 'ws-bio'))

  s.calls.length = 0
  s.setWorkbenchMode({ route: 'session', workspaceId: 'ws-default' })
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-workspace-quick-create'] === 'ws-bio').props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'createSession' && c.input?.workspaceId === 'ws-bio' && c.input?.cwd === '/Users/dev/ws-bio'))
  assert.ok(s.calls.some(c => c.kind === 'openSessionMode' && c.sessionId === 's-new-1' && c.options?.workspaceId === 'ws-bio'))

  // 6. Workspace header ⋯ menu provides New Canvas, New Session, Rename workspace, Remove workspace registration
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-bio').props.onClick()
  await s.flush()
  const wsMenu = findOne(s.tree(), n => n.props?.['data-td-workspace-menu'] === 'ws-bio')
  assert.ok(wsMenu && 'data-td-floating-popover' in wsMenu.props)
  assert.ok(findOne(wsMenu, n => n.props?.['data-td-action'] === 'ws-new-canvas'))
  assert.ok(findOne(wsMenu, n => n.props?.['data-td-action'] === 'ws-new-session'))
  assert.ok(findOne(wsMenu, n => n.props?.['data-td-action'] === 'ws-rename'))
  assert.ok(findOne(wsMenu, n => n.props?.['data-td-action'] === 'ws-delete'))
  assert.equal(findOne(wsMenu, n => n.props?.['data-td-action'] === 'ws-set-default'), null, 'retired Set Default action must be removed')

  // Rename workspace via header ⋯ menu
  findOne(wsMenu, n => n.props?.['data-td-action'] === 'ws-rename').props.onClick()
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-rename' in n.props).props.onChange({ target: { value: '水稻耐盐课题（修订）' } })
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-rename' in n.props).props.onKeyDown({ key: 'Enter', preventDefault() {} })
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'renameWorkspace'), [{ kind: 'renameWorkspace', id: 'ws-bio', title: '水稻耐盐课题（修订）' }])

  // 7. Canvas row ⋯ menu offers explicit "Move to another workspace" wired to sidebarBridge.moveCanvasToWorkspace
  s.calls.length = 0
  findOne(s.tree(), n => n.props?.['data-td-canvas-more'] === 'c-1').props.onClick()
  await s.flush()
  const cMenu = findOne(s.tree(), n => n.props?.['data-td-canvas-menu'] === 'c-1')
  const moveTrigger = findOne(cMenu, n => n.props?.['data-td-action'] === 'canvas-move-workspace')
  assert.ok(moveTrigger, 'canvas ⋯ menu must expose Move to another workspace')
  moveTrigger.props.onClick()
  await s.flush()
  const moveTarget = findOne(s.tree(), n => n.props?.['data-td-move-canvas-target'] === 'ws-bio')
  assert.ok(moveTarget, 'target workspace option must render')
  moveTarget.props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'moveCanvasToWorkspace'),
    [{ kind: 'moveCanvasToWorkspace', projectId: 'c-1', workspaceId: 'ws-bio' }],
  )
  const bioAfterMove = findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-bio')
  assert.ok(findOne(bioAfterMove, n => n.props?.['data-td-project'] === 'c-1'), 'moved canvas must appear inside target workspace group')

  // 7b. Canvas move error surfaces MoveCanvasWorkspaceResult.error (not only legacy result.reason)
  const moveFail = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-a', title: 'Alpha', path: '/tmp/alpha', sessionIds: [] },
      { workspaceId: 'ws-b', title: 'Beta', path: '/tmp/beta', sessionIds: [] },
    ],
    projects: [
      { id: 'c-fail', name: '待移动画布', updatedAt: 100, archived: false, workspaceId: 'ws-a' },
    ],
    moveCanvasToWorkspace: async () => ({ ok: false, error: '目标工作区不存在或已移除登记' }),
  })
  findOne(moveFail.tree(), n => n.props?.['data-td-canvas-more'] === 'c-fail').props.onClick()
  await moveFail.flush()
  findOne(moveFail.tree(), n => n.props?.['data-td-action'] === 'canvas-move-workspace').props.onClick()
  await moveFail.flush()
  findOne(moveFail.tree(), n => n.props?.['data-td-move-canvas-target'] === 'ws-b').props.onClick()
  await moveFail.flush()
  assert.match(textOf(moveFail.tree()), /目标工作区不存在或已移除登记/, 'sidebar move error must surface result.error')

  // 8. Removing workspace registration happens immediately (no blocking modal), shows undo toast, and moves canvases/sessions into bottom 未分组
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-bio').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-delete').props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-workspace-delete-dialog']), null, 'remove workspace must not open a blocking confirm dialog')
  assert.deepEqual(s.calls.filter(c => c.kind === 'deleteWorkspace'), [{ kind: 'deleteWorkspace', id: 'ws-bio' }])
  assert.ok(findOne(s.tree(), n => 'data-td-workspace-undo' in n.props), 'remove workspace toast must expose Undo action')
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-bio'), null)
  const ungroupedAfterDelete = findOne(s.tree(), n => 'data-td-ungrouped-group' in n.props)
  assert.ok(ungroupedAfterDelete, 'bottom Ungrouped group must remain visible')
  assert.ok(findOne(ungroupedAfterDelete, n => n.props?.['data-td-project'] === 'c-2'), 'deleted workspace canvas must move to Ungrouped')
  assert.ok(findOne(ungroupedAfterDelete, n => n.props?.['data-td-project'] === 'c-1'), 'moved canvas in deleted workspace must move to Ungrouped')
  assert.ok(findOne(ungroupedAfterDelete, n => n.props?.['data-td-project'] === 'c-legacy'), 'legacy unbound canvas stays in Ungrouped')
  assert.ok(findOne(ungroupedAfterDelete, n => n.props?.['data-td-session'] === 's-2'), 'deleted workspace session must move to Ungrouped')
  assert.ok(findOne(ungroupedAfterDelete, n => n.props?.['data-td-session'] === 's-cwd'), 'deleted workspace cwd session must move to Ungrouped')

  // 9. Header "Add workspace" button connects directly to dsh pickDirectory -> workspaces.create
  s.calls.length = 0
  const addWsBtn = findOne(s.tree(), n => 'data-td-workspace-add' in n.props)
  assert.ok(addWsBtn, 'header bar must render Add workspace trigger')
  addWsBtn.props.onClick()
  await s.flush()
  assert.equal(s.calls.filter(c => c.kind === 'pickDirectory').length, 1)
  assert.ok(s.calls.some(c => c.kind === 'createWorkspace' && c.input?.path === '/tmp/picked-lab'))
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-workspace-group'] && textOf(n).includes('picked-lab')))

  // 10. Header "Add workspace" prefers dsh sidebar.workspaces.directoryFlow slot when occupied
  let flowOwnerProps = null
  const withFlow = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-1', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] }],
    directoryFlow: (owner) => {
      flowOwnerProps = owner
      return null
    },
  })
  findOne(withFlow.tree(), n => 'data-td-workspace-add' in n.props).props.onClick()
  await withFlow.flush()
  assert.equal(flowOwnerProps?.open, true, 'occupied directoryFlow slot must open on Add workspace click')
  assert.equal(withFlow.calls.filter(c => c.kind === 'pickDirectory').length, 0)
  flowOwnerProps.onPicked('/Users/dev/adopted-repo')
  await withFlow.flush()
  assert.ok(withFlow.calls.some(c => c.kind === 'createWorkspace' && c.input?.path === '/Users/dev/adopted-repo'))
  assert.equal(flowOwnerProps?.open, false)

  // 11. Header "Add workspace" never falls back to openWorkspaceInitDialog when host lacks directoryFlow and pickDirectory; shows alert note (#326)
  const fallbackAdd = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    disablePickDirectory: true,
    workspaces: [{ workspaceId: 'ws-1', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] }],
  })
  findOne(fallbackAdd.tree(), n => 'data-td-workspace-add' in n.props).props.onClick()
  await fallbackAdd.flush()
  assert.equal(fallbackAdd.calls.filter(c => c.kind === 'openWorkspaceInitDialog').length, 0)
  assert.ok(findOne(fallbackAdd.tree(), n => 'data-td-workspace-note' in n.props && n.props.role === 'alert'))

  // 12b. Workbench caller invoking hostApi.researchMaterials.addWorkspace() routes through directoryFlow slot and settles on pick/cancel (#326)
  let flowProps2 = null
  const withFlowBridge = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-1', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] }],
    directoryFlow: (owner) => {
      flowProps2 = owner
      return null
    },
  })
  const pickPromise = withFlowBridge.win.__dshThoughtDagHost.researchMaterials.addWorkspace()
  await withFlowBridge.flush()
  assert.equal(flowProps2?.open, true)
  flowProps2.onPicked('/Users/dev/via-bridge')
  const pickedWs = await pickPromise
  assert.equal(pickedWs?.path, '/Users/dev/via-bridge')
  assert.equal(withFlowBridge.calls.some(c => c.kind === 'createWorkspace' && c.input?.path === '/Users/dev/via-bridge'), true)

  const cancelPromise = withFlowBridge.win.__dshThoughtDagHost.researchMaterials.addWorkspace()
  await withFlowBridge.flush()
  assert.equal(flowProps2?.open, true)
  flowProps2.onCancel()
  assert.equal(await cancelPromise, null)

  // 12. Collapsed 56px rail keeps the 6 settled slots and mode-aware quick new
  const rail = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: true,
    includeSettingsSlot: true,
    workspaces: [{ workspaceId: 'ws-1', title: '主工作区', path: '/tmp/ws-1', sessionIds: ['s-1'] }],
    defaultWorkspaceId: 'ws-1',
    initialMode: { route: 'canvas', workspaceId: 'ws-1' },
    createSession: async () => ({ sessionId: 's-rail-new-1' }),
  })
  assert.equal(findOne(rail.tree(), n => 'data-td-sidebar-workspaces-toggle' in n.props), null)
  const visibleButtons = findAll(rail.tree(), n => n.tag === 'button' && !isHiddenInTree(n))
  assert.equal(visibleButtons.length, 6, 'collapsed 56px rail must render exactly 6 slots')
  assert.ok('data-td-sidebar-brand-home' in visibleButtons[0].props)
  assert.ok('data-td-sidebar-toggle' in visibleButtons[1].props)
  assert.ok('data-td-sidebar-rail-search' in visibleButtons[2].props)
  assert.ok('data-td-sidebar-quick-new' in visibleButtons[3].props)
  assert.ok('data-td-sidebar-rail-tools' in visibleButtons[4].props)
  assert.ok('data-phytory-mc-trigger' in visibleButtons[5].props)

  visibleButtons[3].props.onClick()
  await rail.flush()
  assert.ok(rail.calls.some(c => c.kind === 'createProject' && c.options?.workspaceId === 'ws-1'))
  assert.equal(rail.activePanel, WORKBENCH_PANEL_ID)

  rail.calls.length = 0
  rail.setWorkbenchMode({ route: 'session', workspaceId: 'ws-1' })
  await rail.flush()
  findOne(rail.tree(), n => 'data-td-sidebar-quick-new' in n.props).props.onClick()
  await rail.flush()
  assert.ok(rail.calls.some(c => c.kind === 'createSession' && c.input?.workspaceId === 'ws-1' && c.input?.cwd === '/tmp/ws-1'))
  assert.ok(rail.calls.some(c => c.kind === 'openSessionMode' && c.sessionId === 's-rail-new-1' && c.options?.workspaceId === 'ws-1'))

  rail.focusLog.length = 0
  findOne(rail.tree(), n => 'data-td-sidebar-rail-search' in n.props).props.onClick()
  await rail.flush()
  assert.equal(rail.collapsed, false)
  assert.ok(rail.focusLog.some(el => el.props?.id === 'td-sidebar-search'))
})

test('CanvasSidebar sets data-phytory-stage-fullscreen to hide outer sidebar cleanly (ADR-0039), handles canvas rename (#F8), and sidebar search (#F12/#F13)', async t => {
  const expanded = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialMode: { route: 'session', workspaceId: 'ws-1', stageFullscreen: false },
    projects: [
      { id: 'proj-1', name: '初始画布', archived: false },
      { id: 'proj-2', name: '对照画布', archived: false },
    ],
  })

  // Stage Fullscreen toggles root attribute for zero-width CSS hiding without mutating collapsed state or stealing focus
  assert.match(clientCssText, /html\[data-phytory-stage-fullscreen="on"\].*display:\s*none/s)
  assert.match(clientCssText, /grid-template-columns:\s*0px minmax\(0,\s*1fr\) 0px/)
  expanded.setWorkbenchMode({ stageFullscreen: true })
  await expanded.flush()
  assert.equal(expanded.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), 'on')
  assert.equal(expanded.collapsed, false, 'fullscreen hides outer sidebar via root attr without mutating collapsed rail state')
  assert.equal(expanded.focusLog.length, 0)
  expanded.setWorkbenchMode({ stageFullscreen: false })
  await expanded.flush()
  assert.equal(expanded.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), null)
  assert.equal(expanded.collapsed, false)

  // Leaving session route clears fullscreen attr even if mode flag lingers
  expanded.setWorkbenchMode({ route: 'canvas', stageFullscreen: true })
  await expanded.flush()
  assert.equal(expanded.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), null)

  // Pre-collapsed sidebar stays pre-collapsed across fullscreen enter/exit with zero toggleSidebar calls
  const preCollapsed = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: true,
    initialMode: { route: 'session', workspaceId: 'ws-1', stageFullscreen: false },
    source: 'corpus',
  })
  const togglesBefore = preCollapsed.calls.filter(c => c.kind === 'toggleSidebar').length
  preCollapsed.setWorkbenchMode({ stageFullscreen: true })
  await preCollapsed.flush()
  assert.equal(preCollapsed.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), 'on')
  preCollapsed.setWorkbenchMode({ stageFullscreen: false })
  await preCollapsed.flush()
  assert.equal(preCollapsed.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), null)
  assert.equal(preCollapsed.calls.filter(c => c.kind === 'toggleSidebar').length, togglesBefore)

  // #F8: workspace header quick-create lands directly without opening rename form; manual rename closes on Escape / outside pointerdown / nav
  const expandedWithWs = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialMode: { route: 'canvas', workspaceId: 'ws-1', stagePresentation: false },
    workspaces: [{ workspaceId: 'ws-1', title: '实验工作区', path: '/tmp/ws-1', sessionIds: [] }],
    projects: [
      { id: 'proj-1', name: '初始画布', archived: false, workspaceId: 'ws-1' },
      { id: 'proj-2', name: '对照画布', archived: false, workspaceId: 'ws-1' },
    ],
  })
  findOne(expandedWithWs.tree(), n => n.props?.['data-td-workspace-quick-create'] === 'ws-1').props.onClick()
  await expandedWithWs.flush()
  assert.equal(findOne(expandedWithWs.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  const openManualRename = async (canvasId) => {
    findOne(expandedWithWs.tree(), n => n.props?.['data-td-canvas-more'] === canvasId).props.onClick()
    await expandedWithWs.flush()
    findOne(expandedWithWs.tree(), n => n.props?.['data-td-action'] === 'canvas-rename').props.onClick()
    await expandedWithWs.flush()
    assert.ok(findOne(expandedWithWs.tree(), n => n.props?.['data-td-canvas-rename-form'] === canvasId))
  }
  const proj1Row = findOne(expandedWithWs.tree(), n => n.props?.['data-td-project'] === 'proj-1')
  assert.equal(proj1Row.props.onDoubleClick, undefined, 'sidebar canvas row must not duplicate rename trigger via onDoubleClick')
  await openManualRename('proj-1')
  expandedWithWs.dispatchDocumentEvent('keydown', { key: 'Escape', isComposing: false, preventDefault() {} })
  await expandedWithWs.flush()
  assert.equal(findOne(expandedWithWs.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  await openManualRename('proj-1')
  expandedWithWs.dispatchDocumentEvent('pointerdown', { target: { closest: () => null } })
  await expandedWithWs.flush()
  assert.equal(findOne(expandedWithWs.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  await openManualRename('proj-1')
  expandedWithWs.setActiveProject('proj-2')
  await expandedWithWs.flush()
  assert.equal(findOne(expandedWithWs.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  // #F12/#F13: #td-sidebar-search, wb-focus-sidebar-search, and zero synthetic data-td-corpus row
  const searchInput = findOne(preCollapsed.tree(), n => 'data-td-workspaces-search' in (n?.props ?? {}))
  assert.equal(searchInput.props.id, 'td-sidebar-search')
  assert.equal(findOne(preCollapsed.tree(), n => 'data-td-corpus' in (n?.props ?? {})), null, 'synthetic 默认画布 corpus row must be removed')
  preCollapsed.dispatchWindowEvent('wb-focus-sidebar-search')
  await preCollapsed.flush()
  assert.equal(preCollapsed.collapsed, false)
})

test('legacy unbound canvases land in bottom 未分组 group, workspace header creates owned canvas, and 0-canvas empty state removes synthetic 默认画布 row (#298)', async t => {
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: [] },
      { workspaceId: 'ws-2', title: '工作区二', path: '/tmp/ws-2', sessionIds: [] },
    ],
    defaultWorkspaceId: 'ws-1',
    projects: [
      { id: 'c-bound', name: '干旱实验画布', archived: false, workspaceId: 'ws-1' },
      { id: 'c-other', name: '其他工作区画布', archived: false, workspaceId: 'ws-2' },
      { id: 'c-draft', name: '临时草稿探索', archived: false, workspaceId: null },
    ],
  })

  // Both registered workspaces and bottom Ungrouped render directly in the tree
  const ws1Group = findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-1')
  const ws2Group = findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-2')
  const ungrouped = findOne(s.tree(), n => 'data-td-ungrouped-group' in n.props)
  assert.ok(findOne(ws1Group, n => n.props?.['data-td-project'] === 'c-bound'))
  assert.ok(findOne(ws2Group, n => n.props?.['data-td-project'] === 'c-other'))
  assert.ok(ungrouped && findOne(ungrouped, n => n.props?.['data-td-project'] === 'c-draft'))

  // Collapse Ungrouped, then search matching c-draft -> auto-expands without false empty state
  findOne(ungrouped, n => n.props?.['data-td-workspace-toggle'] === '').props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-workspace-body'] === ''), null)
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '草稿探索' } })
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-no-match' in n.props), null)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-draft'))

  // Clear search and click workspace header quick-create on ws-1 -> passes { workspaceId: 'ws-1' } and lands inside ws-1
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '' } })
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-workspace-quick-create'] === 'ws-1').props.onClick()
  await s.flush()
  const createCall = s.calls.find(c => c.kind === 'createProject')
  assert.ok(createCall && createCall.options?.workspaceId === 'ws-1', 'workspace quick-create must pass concrete workspaceId')
  assert.ok(findOne(findOne(s.tree(), n => n.props?.['data-td-workspace-group'] === 'ws-1'), n => n.props?.['data-td-project'] === createCall.id))

  // 0-canvas empty state (corpus): zero synthetic data-td-corpus row
  const emptyS = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    source: 'corpus',
    workspaces: [{ workspaceId: 'ws-1', title: 'default-workspace', path: '/tmp/default-workspace', sessionIds: [] }],
    projects: [],
  })
  assert.equal(findOne(emptyS.tree(), n => 'data-td-corpus' in n.props), null, 'data-td-corpus must not render on 0-canvas empty state')
  assert.equal(findOne(emptyS.tree(), n => 'data-td-subgroup-heading' in n.props), null, 'empty workspace must omit subgroup headings and empty rows')
})

test('floating row ⋯ menus flip upward near viewport bottom, boundary confirmations use native <dialog>.showModal() with glossary-clean copy, and remove workspace unregisters immediately with undo toast (ADR-0043 #324)', async t => {
  const now = Date.now()
  const bottomTriggerRect = { left: 232, right: 260, top: 710, bottom: 740, width: 28, height: 30 }
  const dialogBoxRect = { left: 430, right: 850, top: 260, bottom: 440, width: 420, height: 180 }

  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    viewport: { width: 1280, height: 768 },
    workspaces: [{ workspaceId: 'ws-1', title: '实验工作区', path: '/tmp/ws-1', sessionIds: ['sess-run'] }],
    defaultWorkspaceId: 'ws-1',
    projects: [{ id: 'cv-1', name: '干旱胁迫机制｜主线', archived: false, workspaceId: 'ws-1' }],
    sessions: {
      ids: ['sess-run'],
      byId: { 'sess-run': { id: 'sess-run', title: '运行中分析会话', displayTitle: '运行中分析会话', updatedAt: now - 1000, cwd: '/tmp/ws-1' } },
    },
    activeArchiveSessions: new Map([['sess-run', [{ label: '脚本执行中' }, { label: '文献索引更新' }]]]),
    getBoundingClientRect(node) {
      if (node.props?.['data-td-canvas-more'] || node.props?.['data-td-session-more']) {
        return bottomTriggerRect
      }
      if (node.tag === 'dialog') {
        return dialogBoxRect
      }
      return null
    },
  })

  // 1. Session row ⋯ menu near bottom edge portals to body, flips upward to top-end, closes on Escape + restores focus
  const sessMore = findOne(s.tree(), n => n.props?.['data-td-session-more'] === 'sess-run')
  sessMore.props.onClick()
  await s.flush()
  const sessMenu = findOne(s.tree(), n => n.props?.['data-td-session-menu'] === 'sess-run')
  assert.ok(sessMenu && 'data-td-floating-popover' in sessMenu.props, 'session row menu must use FloatingPopover')
  assert.equal(sessMenu.props['data-placement'], 'top-end', 'bottom-edge session row menu must flip upward')
  assert.ok(parseInt(sessMenu.props.style.top, 10) < bottomTriggerRect.top, 'flipped-up session menu must sit above row trigger')
  assert.ok(findOne(sessMenu, n => n.props?.['data-td-action'] === 'archive'))
  assert.ok(findOne(sessMenu, n => n.props?.['data-td-action'] === 'copy'))

  s.focusLog.length = 0
  s.dispatchDocumentEvent('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} })
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-session-menu'] === 'sess-run'), null)
  assert.ok(s.focusLog.some(el => el.props?.['data-td-session-more'] === 'sess-run'), 'Escape must restore focus to session ⋯ trigger')

  // 2. Archive active session opens native <dialog>.showModal() with glossary copy, backdrop drag guard, and Escape cancel
  findOne(s.tree(), n => n.props?.['data-td-session-more'] === 'sess-run').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'archive').props.onClick()
  await s.flush()
  const archiveDialog = findOne(s.tree(), n => n.props?.['data-td-archive-dialog'] === 'sess-run')
  assert.ok(archiveDialog && archiveDialog.tag === 'dialog', 'archive active session confirmation must be a native <dialog>')
  assert.equal(archiveDialog.props.closedby, 'any')
  assert.equal(archiveDialog.props.role, undefined, 'native modal <dialog> must not duplicate role="dialog"')
  assert.equal(archiveDialog.props['aria-modal'], undefined, 'native modal <dialog> must not duplicate aria-modal')
  assert.equal(archiveDialog.open, true, 'native <dialog> must be opened via showModal()')
  assert.ok(s.dialogStateLog.some(entry => entry.op === 'showModal' && entry.key === archiveDialog.props['aria-labelledby']))
  const archiveText = textOf(archiveDialog)
  assert.match(archiveText, /运行中分析会话/)
  assert.match(archiveText, /2 个任务正在运行/)
  assert.equal(/本地证据投影|\bdsh\b|registry/i.test(archiveText), false)
  assert.equal(findOne(archiveDialog, n => 'data-td-archive-cancel' in n.props).props.autoFocus, true, 'safe Cancel button must be autofocused')

  // English localization check for archive active session modal
  s.setLocale('en')
  const archiveDialogEn = findOne(s.tree(), n => n.props?.['data-td-archive-dialog'] === 'sess-run')
  const archiveTextEn = textOf(archiveDialogEn)
  assert.match(archiveTextEn, /Archive active session\?/)
  assert.match(archiveTextEn, /2 active task/)
  assert.equal(textOf(findOne(archiveDialogEn, n => 'data-td-archive-cancel' in n.props)), 'Cancel')
  assert.equal(textOf(findOne(archiveDialogEn, n => 'data-td-archive-stop' in n.props)), 'Stop tasks and archive')
  assert.equal(/本地证据投影|\bdsh\b|registry/i.test(archiveTextEn), false)
  s.setLocale('zh')

  // Text-selection drag starting inside dialog and releasing on backdrop must NOT dismiss
  const archiveDialogCurrent = findOne(s.tree(), n => n.props?.['data-td-archive-dialog'] === 'sess-run')
  archiveDialogCurrent.props.onPointerDown?.({ target: archiveDialogCurrent, clientX: 500, clientY: 320 })
  archiveDialogCurrent.props.onPointerUp?.({ target: archiveDialogCurrent, clientX: 20, clientY: 20 })
  await s.flush()
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-archive-dialog'] === 'sess-run'), 'drag from inside to backdrop must not close modal')

  // Escape (onCancel) dismisses and returns focus to session ⋯ trigger
  s.focusLog.length = 0
  let cancelPrevented = false
  findOne(s.tree(), n => n.props?.['data-td-archive-dialog'] === 'sess-run').props.onCancel({ preventDefault() { cancelPrevented = true } })
  await s.flush()
  assert.equal(cancelPrevented, true)
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-archive-dialog'] === 'sess-run'), null)
  assert.ok(s.focusLog.some(el => el.props?.['data-td-session-more'] === 'sess-run'), 'cancelling archive modal must restore focus to trigger')

  // 3. Canvas row ⋯ menu flips upward + delete canvas uses native <dialog>.showModal() + zero jargon in dialog and post-delete note
  findOne(s.tree(), n => n.props?.['data-td-canvas-more'] === 'cv-1').props.onClick()
  await s.flush()
  const canvasMenu = findOne(s.tree(), n => n.props?.['data-td-canvas-menu'] === 'cv-1')
  assert.ok(canvasMenu && 'data-td-floating-popover' in canvasMenu.props, 'canvas row menu must use FloatingPopover')
  assert.equal(canvasMenu.props['data-placement'], 'top-end', 'bottom-edge canvas row menu must flip upward')
  findOne(canvasMenu, n => n.props?.['data-td-action'] === 'canvas-delete').props.onClick()
  await s.flush()

  const canvasDialog = findOne(s.tree(), n => n.props?.['data-td-canvas-delete-dialog'] === 'cv-1')
  assert.ok(canvasDialog && canvasDialog.tag === 'dialog', 'delete canvas confirmation must be a native <dialog>')
  assert.equal(canvasDialog.open, true)
  const canvasDialogText = textOf(canvasDialog)
  assert.match(canvasDialogText, /无法恢复/)
  assert.match(canvasDialogText, /对话会话与本地工作区文件不受影响/)
  assert.equal(/本地证据投影|\bdsh\b|registry/i.test(canvasDialogText), false, 'delete canvas modal copy must eliminate legacy jargon')
  assert.equal(findOne(canvasDialog, n => 'data-td-canvas-delete-cancel' in n.props).props.autoFocus, true)

  // English localization check for delete canvas modal
  s.setLocale('en')
  const canvasDialogEn = findOne(s.tree(), n => n.props?.['data-td-canvas-delete-dialog'] === 'cv-1')
  const canvasDialogTextEn = textOf(canvasDialogEn)
  assert.match(canvasDialogTextEn, /Delete canvas\?/)
  assert.match(canvasDialogTextEn, /Saved conversation sessions and local workspace files are unaffected/)
  assert.equal(textOf(findOne(canvasDialogEn, n => 'data-td-canvas-delete-cancel' in n.props)), 'Cancel')
  assert.equal(textOf(findOne(canvasDialogEn, n => 'data-td-canvas-delete-confirm' in n.props)), 'Delete canvas')
  assert.equal(/本地证据投影|\bdsh\b|registry/i.test(canvasDialogTextEn), false)
  s.setLocale('zh')

  // Confirm delete and verify post-delete canvas note is also jargon-free
  findOne(canvasDialog, n => 'data-td-canvas-delete-confirm' in n.props).props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'deleteProject' && c.id === 'cv-1'))
  const canvasNoteText = textOf(findOne(s.tree(), n => 'data-td-canvas-note' in n.props))
  assert.equal(/本地证据投影|\bdsh\b|registry/i.test(canvasNoteText), false, 'post-delete canvas note must eliminate legacy jargon')

  // 4. Remove workspace immediately unregisters without modal and shows an Undo toast in zh & en that restores path + title
  s.calls.length = 0
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-1').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-delete').props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-workspace-delete-dialog'] === 'ws-1'), null, 'remove workspace must skip modal confirmation')
  assert.deepEqual(s.calls.filter(c => c.kind === 'deleteWorkspace'), [{ kind: 'deleteWorkspace', id: 'ws-1' }])
  const removeBanner = findOne(s.tree(), n => 'data-td-workspace-note' in n.props)
  assert.ok(removeBanner && removeBanner.props.role === 'status')
  assert.match(textOf(removeBanner), /撤销/)
  const undoBtn = findOne(removeBanner, n => 'data-td-workspace-undo' in n.props)
  assert.ok(undoBtn, 'remove workspace banner must render Undo button')

  // English localization check for undo toast
  s.setLocale('en')
  const undoBtnEn = findOne(s.tree(), n => 'data-td-workspace-undo' in n.props)
  assert.equal(textOf(undoBtnEn), 'Undo')
  s.setLocale('zh')

  // Clicking Undo re-registers the removed workspace with its original path and title
  findOne(s.tree(), n => 'data-td-workspace-undo' in n.props).props.onClick()
  await s.flush()
  const createCall = s.calls.find(c => c.kind === 'createWorkspace')
  assert.ok(createCall && createCall.input?.path === '/tmp/ws-1', 'Undo must re-register original workspace path')
  const restoredGroup = findOne(s.tree(), n => n.props?.['data-td-workspace-group'] && textOf(n).includes('实验工作区'))
  assert.ok(restoredGroup, 'Undo must restore original workspace title')
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-undo' in n.props), null, 'Undo button clears after restoring')

  // 5. CSS contracts: floating row menu has no grid-column: 1 / -1; native dialog scopes display to [open] and enforces scroll containment; no unmodal .dsh-td-ws-dialog
  assert.equal(/\.dsh-td-ws-menu\s*\{[^}]*grid-column/i.test(clientCssText), false, 'row menu must not expand in-flow with grid-column')
  assert.equal(/\.dsh-td-ws-dialog\s*\{[^}]*position:\s*absolute/i.test(clientCssText), false, 'legacy unmodal position: absolute .dsh-td-ws-dialog must be removed')
  assert.match(clientCssText, /dialog\.dsh-td-confirm-dialog\[open\]\s*\{[^}]*display:\s*flex/)
  assert.match(clientCssText, /dialog\.dsh-td-confirm-dialog:modal\s*\{[^}]*overscroll-behavior:\s*contain/)
  assert.match(clientCssText, /dialog\.dsh-td-confirm-dialog::backdrop\s*\{[^}]*overflow:\s*hidden[\s\S]*?overscroll-behavior:\s*contain/)
})

test('row density, 2-line untitled sessions, non-wrapping filter chip, and graceful disabled full-text search degradation (T4 F7/F8)', async t => {
  const d1 = new Date(2026, 10, 5, 14, 30, 0).getTime()
  const d2 = new Date(2026, 10, 6, 9, 15, 0).getTime()
  const uuid1 = 'session-12345678-1234-4123-8123-123456789abc'
  const uuid2 = 'session-abcdef12-3456-4789-abcd-ef1234567890'
  const fullLabel = (sess) => sess.title?.trim()
    ? sess.title
    : `未命名会话 · ${sess.id} · 更新 2026-11-05 UTC · ${sess.cwd?.split('/').at(-1) ?? ''}`

  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-bio', title: '玉米抗旱课题', path: '/private/var/folders/xx/tmp-bio', sessionIds: [uuid1] },
    ],
    projects: [
      {
        id: 'cv-locked',
        name: '抗旱性状定位｜GWAS 与转录组联合分析主线很长很长标题',
        archived: false,
        titleLocked: true,
        titleSource: 'user',
        workspaceId: 'ws-bio',
      },
    ],
    sessions: {
      ids: [uuid1, uuid2],
      byId: {
        [uuid1]: { id: uuid1, title: null, updatedAt: d1, cwd: '/private/var/folders/xx/tmp-bio/nested-run' },
        [uuid2]: { id: uuid2, title: '   ', updatedAt: d2, cwd: '/Users/researcher/projects/scratch-lab' },
      },
    },
    sessionLabel: fullLabel,
    sessionSearch: async () => {
      const err = new Error('SessionQueryError: session search is disabled (openAt "never")')
      err.name = 'SessionQueryError'
      throw err
    },
  })

  // 1. Legacy canvas with titleLocked: true loads cleanly without padlock icons, lock attributes, locked tooltip, lock status row, or unlock action
  const lockedItem = findOne(s.tree(), n => n.props?.['data-td-canvas-item'] === 'cv-locked')
  assert.ok(lockedItem)
  assert.equal('data-td-canvas-locked' in lockedItem.props, false, 'canvas row must not expose legacy lock attribute')
  assert.equal(findOne(s.tree(), n => 'data-td-canvas-lock-indicator' in n.props), null, 'canvas row must not render persistent lock icon')
  const lockedBtn = findOne(lockedItem, n => n.props?.['data-td-project'] === 'cv-locked')
  assert.equal(lockedBtn.props.title, '抗旱性状定位｜GWAS 与转录组联合分析主线很长很长标题')
  assert.equal(/已锁定|locked/i.test(lockedBtn.props.title), false)
  findOne(lockedItem, n => n.props?.['data-td-canvas-more'] === 'cv-locked').props.onClick()
  await s.flush()
  const lockedMenu = findOne(s.tree(), n => n.props?.['data-td-canvas-menu'] === 'cv-locked')
  assert.equal(findOne(lockedMenu, n => n.props?.['data-td-canvas-lock-status'] === 'cv-locked'), null, 'canvas menu must omit lock status header')
  assert.equal(findOne(lockedMenu, n => n.props?.['data-td-action'] === 'canvas-unlock-title'), null, 'canvas menu must omit unlock auto-naming action')
  assert.ok(findOne(lockedMenu, n => n.props?.['data-td-action'] === 'canvas-rename'), 'canvas menu must keep rename action')
  assert.ok(findOne(lockedMenu, n => n.props?.['data-td-action'] === 'canvas-regenerate-title'), 'canvas menu must keep regenerate title action')
  // Close menu
  findOne(lockedItem, n => n.props?.['data-td-canvas-more'] === 'cv-locked').props.onClick()
  await s.flush()

  // 2. Untitled sessions render in compact 2 lines (local date · workspace/basename), hiding 36-char UUIDs while preserving full tooltip
  const row1 = findOne(s.tree(), n => n.props?.['data-td-session'] === uuid1)
  assert.ok(row1 && row1.props['data-td-session-untitled'] === 'true')
  assert.equal(row1.props.title, fullLabel({ id: uuid1, title: null, cwd: '/private/var/folders/xx/tmp-bio/nested-run' }), 'full sessionLabel must remain in tooltip title')
  const row1Title = findOne(row1, n => hasClass(n, 'dsh-td-ws-session-title'))
  const row1Meta = findOne(row1, n => hasClass(n, 'dsh-td-ws-session-meta'))
  assert.equal(textOf(row1Title), '未命名会话')
  assert.equal(textOf(row1Meta), '2026-11-05 · 玉米抗旱课题')
  assert.equal(textOf(row1).includes(uuid1), false, 'visible untitled session row must not leak raw 36-char UUID')
  assert.equal(textOf(row1).includes('tmp-bio'), false, 'matched workspace title must replace raw temp directory path')

  const row2 = findOne(s.tree(), n => n.props?.['data-td-session'] === uuid2)
  const row2Meta = findOne(row2, n => hasClass(n, 'dsh-td-ws-session-meta'))
  assert.equal(textOf(row2Meta), '2026-11-06 · scratch-lab', 'unmatched untitled session falls back to real cwd basename')
  assert.equal(textOf(row2).includes(uuid2), false)

  // Temp/test directory basenames must NEVER leak on line 2 when no workspace matches
  for (const tempCwd of [
    '/tmp/run-42',
    '/private/tmp/scratch',
    '/var/folders/abc/T/scratch-lab',
    '/private/var/folders/xx/T/some-dir',
    'C:\\Users\\dev\\AppData\\Local\\Temp\\phytory-run',
    '/Users/dev/phytory-verify-9988',
    '/Users/dev/tmp-session',
    '/Users/dev/tmp_run1',
  ]) {
    assert.equal(
      formatSidebarUntitledSessionMeta({ id: 'sess-temp', title: null, updatedAt: d2, cwd: tempCwd }, { workspaces: [] }),
      '2026-11-06',
      `temp directory path "${tempCwd}" must not leak basename in untitled session metadata`,
    )
  }

  // English locale untitled line 1
  s.setLocale('en')
  assert.equal(textOf(findOne(findOne(s.tree(), n => n.props?.['data-td-session'] === uuid1), n => hasClass(n, 'dsh-td-ws-session-title'))), 'Untitled session')
  s.setLocale('zh')

  // 3. Disabled full-text search degrades calmly without raw English SessionQueryError alert and still renders empty-match UI
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '完全不存在的词' } })
  await s.advanceTimers(300)
  assert.equal(findOne(s.tree(), n => 'data-td-content-error' in n.props), null, 'disabled search must not render error alert')
  assert.equal(textOf(s.tree()).includes('SessionQueryError'), false, 'raw English SessionQueryError must never surface')
  assert.equal(textOf(s.tree()).includes('openAt'), false)
  const disabledNote = findOne(s.tree(), n => 'data-td-content-disabled' in n.props)
  assert.ok(disabledNote && textOf(disabledNote).includes('当前仅按标题搜索'))
  assert.notEqual(disabledNote.props.role, 'alert')
  const noMatch = findOne(s.tree(), n => 'data-td-no-match' in n.props)
  assert.ok(noMatch, 'no-match empty state must still render when full-text search is disabled')

  // Real unexpected search failure still renders as alert
  const errSearch = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    sessionSearch: async () => { throw new Error('IPC channel reset') },
  })
  findOne(errSearch.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: 'something' } })
  await errSearch.advanceTimers(300)
  const realErr = findOne(errSearch.tree(), n => 'data-td-content-error' in n.props)
  assert.ok(realErr && realErr.props.role === 'alert' && textOf(realErr).includes('IPC channel reset'))

  // 4. CSS contracts for hover/focus-within ⋯ reveal, touch fallback, 2-line untitled clamp, and single-line filter chip 清除
  assert.match(clientCssText, /\.dsh-td-ws-more\s*\{[^}]*opacity:\s*0/)
  assert.match(clientCssText, /\.dsh-td-ws-item:hover\s+\.dsh-td-ws-more[\s\S]*?\.dsh-td-ws-item:focus-within\s+\.dsh-td-ws-more[\s\S]*?\.dsh-td-ws-more\[aria-expanded="true"\][\s\S]*?opacity:\s*1/)
  assert.match(clientCssText, /@media\s*\(\s*hover:\s*none\s*\)\s*\{[\s\S]*?\.dsh-td-ws-more\s*\{[^}]*opacity:\s*1/)
  assert.equal(/\.dsh-td-ws-row\[data-td-session-untitled="true"\]\s+\.dsh-td-ws-label\s*\{[^}]*-webkit-line-clamp:\s*unset/i.test(clientCssText), false, 'old multi-line untitled override must be removed')
  assert.match(clientCssText, /\.dsh-td-ws-session-meta\s*\{[^}]*white-space:\s*nowrap[\s\S]*?text-overflow:\s*ellipsis/)
  assert.match(clientCssText, /\.dsh-td-ws-filter-chip\s+button\s*\{[^}]*white-space:\s*nowrap[\s\S]*?flex-shrink:\s*0/)
})

test('per-subgroup 5-item watermarks, Show more / Show less, auto-raise for active/running/search items, persisted group expansion, and 3.5s auto-dismiss toasts (#298)', async t => {
  const now = Date.now()
  const manyProjects = Array.from({ length: 12 }, (_, i) => ({
    id: `cv-${i + 1}`,
    name: `实验画布-${i + 1}`,
    archived: false,
    workspaceId: 'ws-1',
  }))
  const sessionIds = Array.from({ length: 12 }, (_, i) => `sess-${i + 1}`)
  const sessionsById = Object.fromEntries(
    sessionIds.map((id, i) => [id, { id, title: `分析会话 ${i + 1}`, updatedAt: now - i * 1000, cwd: '/tmp/ws-1' }]),
  )

  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds },
      { workspaceId: 'ws-2', title: '工作区二', path: '/tmp/ws-2', sessionIds: [] },
    ],
    defaultWorkspaceId: 'ws-1',
    projects: manyProjects,
    activeProjectId: 'cv-1',
    sessions: { ids: sessionIds, byId: sessionsById },
  })

  // 1. Canvas subgroup defaults to 5-item watermark, expands incrementally by +5, then collapses cleanly
  assert.equal(findAll(s.tree(), n => 'data-td-project' in n.props).length, 5, 'canvases must enforce 5-item default watermark')
  const cvMore1 = findOne(s.tree(), n => n.props?.['data-td-canvases-show-more'] === 'ws-1')
  assert.ok(cvMore1 && textOf(cvMore1) === '显示更多（剩余 7 条）')
  cvMore1.props.onClick()
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-project' in n.props).length, 10)
  const cvMore2 = findOne(s.tree(), n => n.props?.['data-td-canvases-show-more'] === 'ws-1')
  assert.ok(cvMore2 && textOf(cvMore2) === '显示更多（剩余 2 条）')
  cvMore2.props.onClick()
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-project' in n.props).length, 12)
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-canvases-show-more'] === 'ws-1'), null)
  const cvLess = findOne(s.tree(), n => n.props?.['data-td-canvases-show-less'] === 'ws-1')
  assert.ok(cvLess && textOf(cvLess) === '收起')
  cvLess.props.onClick()
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-project' in n.props).length, 5)

  // Active canvas beyond index 4 auto-raises canvas watermark to keep it visible
  s.setActiveProject('cv-8')
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-project' in n.props).length, 8)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'cv-8'))

  // Search reveals cv-12 directly without Show more button
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '实验画布-12' } })
  await s.flush()
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'cv-12'))
  assert.equal(findOne(s.tree(), n => 'data-td-canvases-show-more' in n.props), null)
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '' } })
  await s.flush()

  // 2. Session subgroup defaults to 5-item watermark, auto-raises for running session, and expands via Show more
  assert.equal(findAll(s.tree(), n => 'data-td-session' in n.props).length, 5, 'sessions must enforce 5-item default watermark')
  const snMore1 = findOne(s.tree(), n => n.props?.['data-td-sessions-show-more'] === 'ws-1')
  assert.ok(snMore1 && textOf(snMore1) === '显示更多（剩余 7 条）')

  // Running session at index 8 (sess-9) auto-raises watermark to 9
  s.setWorkbenchMode({ sessionActivities: { 'sess-9': 'running' } })
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-session' in n.props).length, 9)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-9'))
  const snMoreAfterRun = findOne(s.tree(), n => n.props?.['data-td-sessions-show-more'] === 'ws-1')
  assert.ok(snMoreAfterRun && textOf(snMoreAfterRun) === '显示更多（剩余 3 条）')
  snMoreAfterRun.props.onClick()
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-session' in n.props).length, 12)

  // 3. Auto-dismissing 3.5s toasts for rowNote (pin) and wsNote ok; errors remain persistent
  findOne(s.tree(), n => n.props?.['data-td-session-more'] === 'sess-1').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'pin').props.onClick()
  await s.flush()
  const pinNote = findOne(s.tree(), n => n.props?.['data-td-session-note'] === 'sess-1')
  assert.ok(pinNote && pinNote.props.role === 'status' && textOf(pinNote).includes('已置顶'))
  await s.advanceTimers(3000)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session-note'] === 'sess-1'), 'rowNote should still show before 3.5s')
  await s.advanceTimers(600)
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-session-note'] === 'sess-1'), null, 'rowNote success feedback must auto-dismiss at 3.5s')

  // wsNote success auto-dismisses at 3.5s (rename workspace)
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-rename').props.onClick()
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-rename' in n.props).props.onChange({ target: { value: '工作区二新名' } })
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-rename' in n.props).props.onKeyDown({ key: 'Enter', preventDefault() {} })
  await s.flush()
  assert.ok(findOne(s.tree(), n => 'data-td-workspace-note' in n.props))
  await s.advanceTimers(3600)
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-note' in n.props), null, 'wsNote success banner must auto-dismiss at 3.5s')

  // wsNote error stays persistent past 10s
  const errWs = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    disablePickDirectory: true,
    workspaces: [{ workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: [] }],
  })
  findOne(errWs.tree(), n => 'data-td-workspace-add' in n.props).props.onClick()
  await errWs.flush()
  await errWs.advanceTimers(10000)
  assert.ok(findOne(errWs.tree(), n => 'data-td-workspace-note' in n.props && n.props.role === 'alert'), 'error banners must remain persistent')

  // 4. Persisted workspace group collapse state survives remount & handles corrupt storage gracefully
  findOne(s.tree(), n => n.props?.['data-td-workspace-toggle'] === 'ws-1').props.onClick()
  await s.flush()
  const rawStored = s.storage.get('thoughtdag.sidebar.group-expansion.v1')
  assert.ok(rawStored, 'workspace group toggle must persist to thoughtdag.sidebar.group-expansion.v1')
  assert.deepEqual(JSON.parse(rawStored), { 'ws-1': false })

  const remounted = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    workspaces: [{ workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: [] }],
    initialStorage: { 'thoughtdag.sidebar.group-expansion.v1': rawStored },
  })
  assert.equal(findOne(remounted.tree(), n => n.props?.['data-td-workspace-toggle'] === 'ws-1').props['aria-expanded'], 'false')
  assert.equal(findOne(remounted.tree(), n => n.props?.['data-td-workspace-body'] === 'ws-1'), null)

  const corrupt = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    workspaces: [{ workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: [] }],
    initialStorage: { 'thoughtdag.sidebar.group-expansion.v1': '{invalid-json' },
  })
  assert.equal(findOne(corrupt.tree(), n => n.props?.['data-td-workspace-toggle'] === 'ws-1').props['aria-expanded'], 'true')
})

test('bottom Tools & Management native host panel entries and mutually exclusive active highlight (T4 F9 / ADR-0034)', async t => {
  const now = Date.now()
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    extraPanels: [
      { id: 'host-plugins', order: 10, label: '插件' },
      { id: 'host-schedules', order: 20, label: '自动化任务' },
    ],
    projects: [{ id: 'cv-1', name: '干旱实验｜主线', archived: false }],
    activeProjectId: 'cv-1',
    sessions: {
      ids: ['sess-1'],
      byId: { 'sess-1': { id: 'sess-1', title: '指标回归会话', updatedAt: now - 1000 } },
    },
  })

  const assertExclusiveCurrent = (predicate, label) => {
    const allCurrent = findAll(s.tree(), n => n.props?.['aria-current'] !== undefined && !('data-td-workspace-option' in n.props))
    assert.equal(allCurrent.length, 1, `expected exactly one active nav item for ${label}, got ${allCurrent.length}`)
    assert.ok(predicate(allCurrent[0]), `active nav item mismatch for ${label}`)
    const activeRows = findAll(s.tree(), n => hasClass(n, 'dsh-td-ws-row') && hasClass(n, 'is-active') && !('data-td-workspace-option' in n.props))
    const expectsRow = 'data-td-project' in allCurrent[0].props || 'data-td-session' in allCurrent[0].props
    assert.equal(activeRows.length, expectsRow ? 1 : 0, `expected ${expectsRow ? 1 : 0} active list rows for ${label}`)
  }

  // 1. Domain Packs button is retired; <details data-td-tools> renders native host panels cleanly
  const tools = findOne(s.tree(), n => 'data-td-tools' in n.props)
  assert.equal(findOne(tools, n => 'data-td-tools-domain-packs' in n.props), null, 'retired Domain Packs entry must be absent')
  assert.ok(findOne(tools, n => n.props?.['data-td-host-panel'] === 'host-plugins'))

  // 2. Canvas mode: ONLY cv-1 is active; brand button never gets aria-current
  assertExclusiveCurrent(n => n.props?.['data-td-project'] === 'cv-1', 'canvas mode')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props['aria-current'], undefined)

  // 3. Switching to host 插件 clears canvas/session active highlights and shows single return bar without duplicate brand button
  findOne(s.tree(), n => n.props?.['data-td-host-panel'] === 'host-plugins').props.onClick()
  await s.flush()
  assertExclusiveCurrent(n => n.props?.['data-td-host-panel'] === 'host-plugins', 'host plugins panel')
  assert.ok(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), 'single return bar must appear in host panel')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props), null, 'expanded host panel must not duplicate brand return button')

  // 4. Returning to native-workbench Session mode highlights ONLY active session; switching to host 自动化任务 immediately clears session active state
  findOne(s.tree(), n => 'data-td-sidebar-return' in n.props).props.onClick()
  await s.flush()
  s.setWorkbenchMode({ route: 'session', sessionId: 'sess-1', settingsCategory: null, settingsSection: null })
  await s.flush()
  assertExclusiveCurrent(n => n.props?.['data-td-session'] === 'sess-1', 'session mode')

  findOne(s.tree(), n => n.props?.['data-td-host-panel'] === 'host-schedules').props.onClick()
  await s.flush()
  assertExclusiveCurrent(n => n.props?.['data-td-host-panel'] === 'host-schedules', 'host schedules panel from session mode')
})

test('WCAG >=28px section toggles, unified SVG chevrons, themed search clear + ⌘K hint, single-ring focus, and 2-axis alignment (T4 F11/F12)', async t => {
  const now = Date.now()
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: ['s-1', 's-arch'] }],
    defaultWorkspaceId: 'ws-1',
    projects: [
      { id: 'cv-1', name: '主线画布', archived: false, workspaceId: 'ws-1' },
      { id: 'cv-unbound', name: '草稿画布', archived: false, workspaceId: null },
      { id: 'cv-arch', name: '归档画布', archived: true, workspaceId: 'ws-1' },
    ],
    sessions: {
      ids: ['s-1', 's-arch'],
      byId: {
        's-1': { id: 's-1', title: '活跃会话', updatedAt: now - 1000, cwd: '/tmp/ws-1' },
        's-arch': { id: 's-arch', title: '已归档会话', updatedAt: now - 2000, cwd: '/tmp/ws-1' },
      },
    },
    archivedSessionIds: ['s-arch'],
  })

  // 1. Workspace group, ungrouped, and archived toggles use unified SVG chevron inside .dsh-td-ws-section-chevron with zero raw ▸/▾ glyphs
  const togglePredicates = [
    ['workspace-ws-1', n => n.props?.['data-td-workspace-toggle'] === 'ws-1'],
    ['ungrouped', n => n.props?.['data-td-workspace-toggle'] === ''],
    ['archived-canvases', n => 'data-td-canvas-archived-toggle' in n.props],
    ['archived-sessions', n => 'data-td-archived-toggle' in n.props],
  ]
  for (const [name, pred] of togglePredicates) {
    const btn = findOne(s.tree(), pred)
    assert.ok(btn, `section toggle "${name}" must render`)
    assert.equal(/[▸▾]/.test(textOf(btn)), false, `section toggle "${name}" must not use raw text triangle glyphs`)
    const chevronWrap = findOne(btn, n => hasClass(n, 'dsh-td-ws-section-chevron'))
    assert.ok(chevronWrap, `section toggle "${name}" must render .dsh-td-ws-section-chevron`)
    const chevronSvg = findOne(chevronWrap, n => n.tag === 'svg' && n.props?.['data-td-icon'] === 'chevron')
    assert.ok(chevronSvg, `section toggle "${name}" must use <SidebarIcon name="chevron" /> SVG`)
  }

  // 2. Search input shows subtle ⌘K hint when empty, switches to themed clear × button when non-empty, and restores focus on clear
  const searchKbd = findOne(s.tree(), n => n.tag === 'kbd' && hasClass(n, 'dsh-td-ws-search-kbd'))
  assert.ok(searchKbd && textOf(searchKbd) === '⌘K')
  assert.equal(findOne(s.tree(), n => 'data-td-search-clear' in n.props), null)

  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '主线' } })
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.tag === 'kbd' && hasClass(n, 'dsh-td-ws-search-kbd')), null)
  const clearBtn = findOne(s.tree(), n => 'data-td-search-clear' in n.props)
  assert.ok(clearBtn && clearBtn.props['aria-label'] === '清除搜索')

  s.setLocale('en')
  assert.equal(findOne(s.tree(), n => 'data-td-search-clear' in n.props).props['aria-label'], 'Clear search')
  s.setLocale('zh')

  s.focusLog.length = 0
  findOne(s.tree(), n => 'data-td-search-clear' in n.props).props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.value, '')
  assert.equal(findOne(s.tree(), n => 'data-td-search-clear' in n.props), null)
  assert.ok(findOne(s.tree(), n => n.tag === 'kbd' && hasClass(n, 'dsh-td-ws-search-kbd')))
  assert.ok(s.focusLog.some(el => el.props?.id === 'td-sidebar-search'), 'clicking search clear must return focus to #td-sidebar-search')

  // Escape on non-empty search input clears it cleanly
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '主线' } })
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onKeyDown({ key: 'Escape', preventDefault() {} })
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.value, '')

  // 3. CSS contracts for 2-axis alignment (including nested host triggerRow wrappers), WCAG >=28px toggle height, WebKit cancel hide, single-ring input focus, and zero-flash brand mark fallback
  assert.match(clientCssText, /\.dsh-td-sidebar:not\(\.is-collapsed\)\s+\.dsh-td-sidebar-account\s*>\s*\*\s*\{[^}]*margin-left:\s*0\s*!important[\s\S]*?margin-right:\s*0\s*!important/)
  assert.match(clientCssText, /\.dsh-td-sidebar:not\(\.is-collapsed\)\s+\.dsh-td-sidebar-account\s+\[class\*="triggerRow"\]\s*\{[^}]*margin-left:\s*0\s*!important[\s\S]*?margin-right:\s*0\s*!important/)
  assert.match(clientCssText, /:where\(\.dsh-td-brand-mark\.is-light-img-loaded\)\s+\.dsh-td-brand-mark-light\s*\{[^}]*opacity:\s*1/)
  assert.match(clientCssText, /\.dsh-td-ws-scroll\s*\{[^}]*scrollbar-gutter:\s*stable/)
  assert.match(clientCssText, /\.dsh-td-ws-section-toggle\s*\{[^}]*min-height:\s*28px/)
  assert.match(clientCssText, /input\[type="search"\]\.dsh-td-ws-search::-webkit-search-cancel-button[\s\S]*?-webkit-appearance:\s*none[\s\S]*?appearance:\s*none/)
  assert.match(clientCssText, /input\.dsh-td-ws-search:focus-visible[\s\S]*?input\.dsh-td-ws-rename:focus-visible[\s\S]*?outline-offset:\s*-1px/)
})

test('collapsed rail Quick New and workspace header actions always assign a concrete workspace (#295/#298)', async t => {
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: true,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/Users/dev/default-workspace', sessionIds: [] },
      { workspaceId: 'ws-alt', title: '备选研究区', path: '/Users/dev/ws-alt', sessionIds: [] },
    ],
    defaultWorkspaceId: 'ws-default',
    initialMode: { route: 'canvas', workspaceId: null },
    createSession: async () => ({ sessionId: 's-bound-1' }),
  })

  // 1. Collapsed rail Quick New in Canvas Mode resolves host default workspace when active mode has none
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-quick-new' in n.props).props.onClick()
  await s.flush()
  assert.ok(
    s.calls.some(c => c.kind === 'createProject' && c.options?.workspaceId === 'ws-default'),
    'collapsed Quick New must inherit host default workspace when no active workspace is set',
  )

  // 2. Clicking workspace ⋯ -> New Session assigns that exact concrete workspace
  s.setCollapsed(false)
  await s.flush()
  s.calls.length = 0
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-alt').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-new-session').props.onClick()
  await s.flush()
  const createCall = s.calls.find(c => c.kind === 'createSession')
  assert.ok(createCall, 'workspace New Session must invoke sessions.create')
  assert.equal(createCall.input?.workspaceId, 'ws-alt')
  assert.equal(createCall.input?.cwd, '/Users/dev/ws-alt')
  const openCall = s.calls.find(c => c.kind === 'openSessionMode')
  assert.ok(openCall && openCall.options?.workspaceId === 'ws-alt')

  // 3. Collapsed rail Quick New in Session Mode inherits active workspaceId
  s.setCollapsed(true)
  await s.flush()
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-quick-new' in n.props).props.onClick()
  await s.flush()
  const railCreateCall = s.calls.find(c => c.kind === 'createSession')
  assert.ok(railCreateCall)
  assert.equal(railCreateCall.input?.workspaceId, 'ws-alt')
  const railOpenCall = s.calls.find(c => c.kind === 'openSessionMode')
  assert.ok(railOpenCall && railOpenCall.options?.workspaceId === 'ws-alt')
})

test('i18n parity: WORKBENCH_LOCALE_DICTS zh/en share identical key sets, non-empty values, matching placeholders, and helper localization', () => {
  const zhKeys = Object.keys(WORKBENCH_LOCALE_DICTS.zh).sort()
  const enKeys = Object.keys(WORKBENCH_LOCALE_DICTS.en).sort()
  assert.deepEqual(zhKeys, enKeys, 'WORKBENCH_LOCALE_DICTS.zh and .en must have identical key sets')
  assert.ok(zhKeys.length >= 140, 'WORKBENCH_LOCALE_DICTS must contain the full workbench dictionary')

  const extractPlaceholders = (str) => [...new Set([...str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]))].sort()
  for (const key of zhKeys) {
    const zhVal = WORKBENCH_LOCALE_DICTS.zh[key]
    const enVal = WORKBENCH_LOCALE_DICTS.en[key]
    assert.equal(typeof zhVal, 'string', `zh.${key} must be a string`)
    assert.equal(typeof enVal, 'string', `en.${key} must be a string`)
    assert.ok(zhVal.trim().length > 0, `zh.${key} must be non-empty`)
    assert.ok(enVal.trim().length > 0, `en.${key} must be non-empty`)
    assert.deepEqual(
      extractPlaceholders(zhVal),
      extractPlaceholders(enVal),
      `placeholder tokens must match between zh.${key} and en.${key}`,
    )
  }

  // Modular helper exports (sidebar-locale & sidebar-pure re-exported via sidebar-shell)
  assert.equal(tWorkbench('panel', 'zh'), '工作台')
  assert.equal(tWorkbench('panel', 'en'), 'Workbench')
  assert.equal(tWorkbench('loadMoreSessionsTemplate', 'en', { count: 7 }), 'Show more (7 remaining)')
  assert.equal(formatWorkbenchText((k) => WORKBENCH_LOCALE_DICTS.en[k], 'confirmDeleteCanvasBody', { name: 'Demo' }).includes('"Demo"'), true)
  assert.equal(isSidebarSystemPath('/private/tmp/scratch'), true)
  assert.equal(isSidebarSystemPath('/Users/researcher/project-a'), false)
  assert.equal(resolveSessionTimeBucket(Date.now() - 1000, Date.now(), { t: (k) => WORKBENCH_LOCALE_DICTS.en[k] }), 'Today')
  assert.equal(resolveActiveSessionModeId({ isWorkbenchActive: true, route: 'session', workbenchSessionId: 's1' }), 's1')
  assert.equal(resolveActiveSessionModeId({ isWorkbenchActive: true, route: 'session', workbenchSessionId: null }), null)
  assert.equal(resolveActiveSessionModeId({ isWorkbenchActive: true, route: 'session', workbenchSessionId: '   ' }), null)
  assert.equal(resolveActiveSessionModeId({ isWorkbenchActive: true, route: 'canvas', workbenchSessionId: 's1' }), null)
  assert.equal(resolveActiveSessionModeId({ isWorkbenchActive: true, route: 'aux', workbenchSessionId: 's1' }), null)
  assert.equal(resolveActiveSessionModeId({ isWorkbenchActive: false, route: 'session', workbenchSessionId: 's1' }), null)
  assert.equal(sessionRowActive({ isWorkbenchActive: true, route: 'session', activeSessionModeId: 's1', sessionId: 's1' }), true)
  assert.equal(sessionRowActive({ isWorkbenchActive: true, route: 'session', activeSessionModeId: null, sessionId: 's1' }), false)
  assert.equal(sessionRowActive({ isWorkbenchActive: true, route: 'canvas', activeSessionModeId: 's1', sessionId: 's1' }), false)
  assert.equal(sessionRowActive({ isWorkbenchActive: true, route: 'aux', activeSessionModeId: 's1', sessionId: 's1' }), false)
})

test('i18n guardrail: workbench/dsh/client-src/*.mjs contains zero hardcoded CJK string literals outside sidebar-locale.mjs', async () => {
  const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/
  const regexPrefixKeywords = new Set([
    'return', 'throw', 'case', 'in', 'of', 'typeof', 'void',
    'delete', 'new', 'yield', 'await', 'else', 'do',
  ])

  const extractJsStringAndTemplateLiterals = (source) => {
    const literals = []
    const len = source.length
    let i = 0
    let line = 1
    let canStartRegex = true
    const templateBraceDepths = []

    const readTemplateChunk = () => {
      const startLine = line
      let text = ''
      while (i < len) {
        const ch = source[i]
        if (ch === '\\') {
          text += ch + (source[i + 1] ?? '')
          if (source[i + 1] === '\n') line += 1
          i += 2
          continue
        }
        if (ch === '`') {
          literals.push({ line: startLine, kind: 'template', text })
          i += 1
          canStartRegex = false
          return
        }
        if (ch === '$' && source[i + 1] === '{') {
          literals.push({ line: startLine, kind: 'template', text })
          i += 2
          templateBraceDepths.push(0)
          canStartRegex = true
          return
        }
        if (ch === '\n') line += 1
        text += ch
        i += 1
      }
      literals.push({ line: startLine, kind: 'template', text })
    }

    while (i < len) {
      const ch = source[i]
      if (ch === '\n') { line += 1; i += 1; continue }
      if (/\s/.test(ch)) { i += 1; continue }
      if (ch === '/' && source[i + 1] === '/') {
        i += 2
        while (i < len && source[i] !== '\n') i += 1
        continue
      }
      if (ch === '/' && source[i + 1] === '*') {
        i += 2
        while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
          if (source[i] === '\n') line += 1
          i += 1
        }
        i += 2
        continue
      }
      if (ch === '/' && canStartRegex) {
        i += 1
        let inClass = false
        while (i < len) {
          const rc = source[i]
          if (rc === '\\') { i += 2; continue }
          if (rc === '[') { inClass = true; i += 1; continue }
          if (rc === ']') { inClass = false; i += 1; continue }
          if (rc === '/' && !inClass) { i += 1; break }
          if (rc === '\n') { line += 1; i += 1; break }
          i += 1
        }
        while (i < len && /[a-z]/i.test(source[i])) i += 1
        canStartRegex = false
        continue
      }
      if (ch === "'" || ch === '"') {
        const quote = ch
        const startLine = line
        let text = ''
        i += 1
        while (i < len) {
          const sc = source[i]
          if (sc === '\\') {
            text += sc + (source[i + 1] ?? '')
            if (source[i + 1] === '\n') line += 1
            i += 2
            continue
          }
          if (sc === quote) { i += 1; break }
          if (sc === '\n') line += 1
          text += sc
          i += 1
        }
        literals.push({ line: startLine, kind: 'string', text })
        canStartRegex = false
        continue
      }
      if (ch === '`') {
        i += 1
        readTemplateChunk()
        continue
      }
      if (ch === '{' && templateBraceDepths.length > 0) {
        templateBraceDepths[templateBraceDepths.length - 1] += 1
        i += 1
        canStartRegex = true
        continue
      }
      if (ch === '}' && templateBraceDepths.length > 0) {
        const depth = templateBraceDepths[templateBraceDepths.length - 1]
        if (depth === 0) {
          templateBraceDepths.pop()
          i += 1
          readTemplateChunk()
          continue
        }
        templateBraceDepths[templateBraceDepths.length - 1] = depth - 1
        i += 1
        canStartRegex = false
        continue
      }
      if (/[A-Za-z_$]/.test(ch)) {
        const start = i
        i += 1
        while (i < len && /[A-Za-z0-9_$]/.test(source[i])) i += 1
        canStartRegex = regexPrefixKeywords.has(source.slice(start, i))
        continue
      }
      if (/[0-9]/.test(ch)) {
        i += 1
        while (i < len && /[0-9a-fA-FxXoObBn._eE]/.test(source[i])) i += 1
        canStartRegex = false
        continue
      }
      if (ch === ')' || ch === ']') {
        canStartRegex = false
      } else if ((ch === '+' && source[i + 1] === '+') || (ch === '-' && source[i + 1] === '-')) {
        i += 2
        continue
      } else {
        canStartRegex = true
      }
      i += 1
    }
    return literals
  }

  // Self-verify scanner: comments and regexes with CJK pass, while string/template CJK literals are caught
  const cleanSample = '// 中文注释\n/* 块注释 */\nconst re = /中文/i\nconst ok = "ASCII only"\n'
  assert.deepEqual(
    extractJsStringAndTemplateLiterals(cleanSample).filter((item) => CJK_RE.test(item.text)),
    [],
  )
  const leakySample = 'const a = "漏网中文"; const b = `模板 ${cond ? \'嵌套中文\' : 1} 文本`;'
  assert.equal(
    extractJsStringAndTemplateLiterals(leakySample).filter((item) => CJK_RE.test(item.text)).length,
    4,
  )

  const clientSrcDir = fileURLToPath(new URL('./client-src', import.meta.url))
  const allMjs = (await readdir(clientSrcDir)).filter((name) => name.endsWith('.mjs')).sort()
  assert.ok(allMjs.includes('sidebar-locale.mjs'), 'locale dictionary module sidebar-locale.mjs must exist')

  const scannedFiles = allMjs.filter((name) => name !== 'sidebar-locale.mjs')
  assert.ok(scannedFiles.length >= 7, `expected at least 7 non-locale client-src modules, found ${scannedFiles.length}`)

  const violations = []
  for (const filename of scannedFiles) {
    const source = await readFile(join(clientSrcDir, filename), 'utf8')
    for (const lit of extractJsStringAndTemplateLiterals(source)) {
      if (CJK_RE.test(lit.text)) {
        violations.push(`${filename}:${lit.line} (${lit.kind}): ${JSON.stringify(lit.text)}`)
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    `hardcoded CJK string literals must live in sidebar-locale.mjs:\n${violations.join('\n')}`,
  )
})

test('Q8=A & Q10=A: sidebar session rows render running/approval activity badges (excluding archived) and dispatch wb-session-renamed on rename', async (t) => {
  const now = Date.now()
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-1', title: '实验工作区', path: '/tmp/ws-1', sessionIds: ['sess-run', 'sess-appr', 'sess-arch'] }],
    defaultWorkspaceId: 'ws-1',
    sessions: {
      ids: ['sess-run', 'sess-appr', 'sess-arch'],
      byId: {
        'sess-run': { id: 'sess-run', title: '流式分析会话', updatedAt: now - 1000, cwd: '/tmp/ws-1' },
        'sess-appr': { id: 'sess-appr', title: '等待审批会话', updatedAt: now - 2000, cwd: '/tmp/ws-1' },
        'sess-arch': { id: 'sess-arch', title: '已归档会话', updatedAt: now - 3000, cwd: '/tmp/ws-1' },
      },
    },
    archivedSessionIds: ['sess-arch'],
  })

  // Initially no badges
  assert.equal(findOne(s.tree(), n => 'data-td-session-activity-badge' in n.props), null)

  // Push running & approval activity statuses from workbenchMode
  s.setWorkbenchMode({
    sessionActivities: {
      'sess-run': 'running',
      'sess-appr': 'approval',
      'sess-arch': 'running',
    },
  })
  await s.flush()

  const runRow = findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-run')
  const apprRow = findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-appr')
  assert.equal(runRow?.props['data-td-session-activity'], 'running')
  assert.equal(apprRow?.props['data-td-session-activity'], 'approval')

  const runBadge = findOne(runRow, n => n.props?.['data-td-session-activity-badge'] === 'running')
  const apprBadge = findOne(apprRow, n => n.props?.['data-td-session-activity-badge'] === 'approval')
  assert.ok(runBadge && hasClass(runBadge, 'dsh-td-ws-activity-badge') && hasClass(runBadge, 'is-running'))
  assert.ok(apprBadge && hasClass(apprBadge, 'dsh-td-ws-activity-badge') && hasClass(apprBadge, 'is-approval'))
  assert.equal(textOf(runBadge), '运行中')
  assert.equal(textOf(apprBadge), '待审批')

  // English localization check
  s.setLocale('en')
  await s.flush()
  const runRowEn = findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-run')
  const apprRowEn = findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-appr')
  assert.equal(textOf(findOne(runRowEn, n => n.props?.['data-td-session-activity-badge'] === 'running')), 'Running')
  assert.equal(textOf(findOne(apprRowEn, n => n.props?.['data-td-session-activity-badge'] === 'approval')), 'Approval')

  // Archived row never displays an active badge
  const archToggle = findOne(s.tree(), n => 'data-td-archived-toggle' in n.props)
  archToggle?.props.onClick()
  await s.flush()
  const archRow = findOne(s.tree(), n => n.props?.['data-td-session'] === 'sess-arch')
  assert.ok(archRow)
  assert.equal(archRow.props['data-td-session-activity'], undefined)
  assert.equal(findOne(archRow, n => 'data-td-session-activity-badge' in n.props), null)

  // Clearing activities removes badges cleanly
  s.setWorkbenchMode({ sessionActivities: {} })
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-session-activity-badge' in n.props), null)

  // host-bridge renameSession sets both code & unsupported when sessions.using is absent, and forwards rename when present
  const unsupportedBridge = createHostBridge({ sessions: {} })
  await assert.rejects(
    () => unsupportedBridge.hostApi.renameSession('sess-1', '新标题'),
    (err) => err?.code === 'HOST_SESSION_RENAME_UNSUPPORTED' && err?.unsupported === true,
  )
  const renamedCalls = []
  const supportedBridge = createHostBridge({
    sessions: {
      using: async (sid, opts, fn) => {
        renamedCalls.push({ sid, source: opts?.source })
        return fn({
          binding: {
            session: {
              rename: async (title) => {
                renamedCalls.push({ title })
                return { ok: true }
              },
            },
          },
        })
      },
    },
  })
  await supportedBridge.hostApi.renameSession('sess-1', '新标题')
  assert.deepEqual(renamedCalls, [{ sid: 'sess-1', source: 'workspaceOperation' }, { title: '新标题' }])
})

test('CanvasSidebar bridges live collapsed state to sidebarBridge across toggle, responsive, Stage Fullscreen, and deferred load, and aligns brand row to 52px (ADR-0029 T1)', async t => {
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialMode: { route: 'session', workspaceId: 'ws-1', stageFullscreen: false },
  })
  assert.equal(s.bridgedSidebarCollapsed, false)
  assert.ok(
    s.calls.some((c) => c.kind === 'setSidebarCollapsed' && c.collapsed === false),
    'initial expanded mount must publish collapsed=false to sidebarBridge',
  )

  // Manual toggle collapses and expands
  findOne(s.tree(), n => 'data-td-sidebar-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.collapsed, true)
  assert.equal(s.bridgedSidebarCollapsed, true)

  findOne(s.tree(), n => 'data-td-sidebar-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(s.collapsed, false)
  assert.equal(s.bridgedSidebarCollapsed, false)

  // Responsive host auto-collapse (<=768px) updates collapsed prop directly
  s.setCollapsed(true)
  await s.flush()
  assert.equal(s.bridgedSidebarCollapsed, true)
  s.setCollapsed(false)
  await s.flush()
  assert.equal(s.bridgedSidebarCollapsed, false)

  // Stage Fullscreen sets root attr while keeping bridged collapsed state intact
  s.setWorkbenchMode({ stageFullscreen: true })
  await s.flush()
  assert.equal(s.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), 'on')
  assert.equal(s.collapsed, false)
  assert.equal(s.bridgedSidebarCollapsed, false)
  s.setWorkbenchMode({ stageFullscreen: false })
  await s.flush()
  assert.equal(s.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), null)
  assert.equal(s.collapsed, false)
  assert.equal(s.bridgedSidebarCollapsed, false)

  // Deferred workbench bridge load after collapsed flipped before resolution syncs latest state
  const deferred = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    workbenchLoadMode: 'deferred',
  })
  deferred.setCollapsed(true)
  await deferred.flush()
  assert.equal(deferred.bridgedSidebarCollapsed, false, 'before bridge resolves, mock bridge still has default false')
  deferred.resolveWorkbench()
  await deferred.flush()
  assert.equal(deferred.bridgedSidebarCollapsed, true, 'once bridge resolves, latest collapsed=true must be published immediately')

  // 52px cross-shell top-bar alignment in client.css (expanded 52px with bottom hairline; collapsed rail resets height & border)
  const brandRule = clientCssText.match(/\.dsh-td-sidebar-brand\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(brandRule, /\bmin-height:\s*52px;/, '.dsh-td-sidebar-brand must use min-height: 52px')
  assert.match(brandRule, /\bheight:\s*52px;/, '.dsh-td-sidebar-brand must use height: 52px')
  assert.match(brandRule, /\bborder-bottom:\s*1px solid var\(--td-line\);/, '.dsh-td-sidebar-brand must align its bottom hairline with .wb-header')

  const collapsedBrandRule = clientCssText.match(/\.dsh-td-sidebar\.is-collapsed\s+\.dsh-td-sidebar-brand\s*\{([^}]*)\}/)?.[1] ?? ''
  assert.match(collapsedBrandRule, /\bheight:\s*auto;/, 'collapsed brand row must reset height: auto so 56px rail icons are not crushed')
  assert.match(collapsedBrandRule, /\bborder-bottom:\s*0;/, 'collapsed brand row must clear border-bottom to avoid double border with rail actions')
})

test('ADR-0031 T2: desktop menu toggleSidebar flips collapsed state end-to-end and quick-search expands collapsed sidebar and focuses #td-sidebar-search', async t => {
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialMode: { route: 'session', workspaceId: 'ws-1', stagePresentation: false },
  })
  assert.ok(s.desktopMenuAdapter, 'entry.mjs must wire desktop menu hostAdapter')
  assert.equal(s.collapsed, false)
  assert.equal(s.bridgedSidebarCollapsed, false)

  // Desktop menu View -> Toggle Left Sidebar (Cmd/Ctrl+B) collapses and syncs sidebarCollapsed
  s.desktopMenuAdapter.toggleSidebar()
  await s.flush()
  assert.equal(s.collapsed, true)
  assert.equal(s.bridgedSidebarCollapsed, true)

  // Desktop menu Edit -> Quick Search (Cmd/Ctrl+K) on non-Canvas route expands collapsed sidebar and focuses #td-sidebar-search
  s.focusLog.length = 0
  s.triggerSidebarSearchFocus()
  await s.flush()
  assert.equal(s.collapsed, false)
  assert.equal(s.bridgedSidebarCollapsed, false)
  assert.ok(
    s.focusLog.some((el) => el.props?.id === 'td-sidebar-search'),
    'expanding sidebar via quick-search must focus #td-sidebar-search',
  )
})

test('ADR-0037 #278: narrow desktop (<=1200px) auto-collapses left sidebar, respects manual user override, and coordinates cleanly with Presentation Mode', async t => {
  assert.equal(NARROW_DESKTOP_MAX_WIDTH, 1200)
  assert.equal(isNarrowDesktopViewport({ innerWidth: 1024 }), true)
  assert.equal(isNarrowDesktopViewport({ innerWidth: 1200 }), true)
  assert.equal(isNarrowDesktopViewport({ innerWidth: 1201 }), false)
  assert.equal(isNarrowDesktopViewport({ innerWidth: 1440, matchMedia: () => ({ matches: true }) }), true)

  // Pure responsive transition matrix
  const enterNarrow = computeResponsiveSidebarTransition({
    wasNarrow: false,
    nextNarrow: true,
    currentCollapsed: false,
    autoCollapsedByNarrow: false,
    userOverrodeNarrow: false,
    stageFullscreen: false,
  })
  assert.deepEqual(enterNarrow, {
    isNarrow: true,
    autoCollapsedByNarrow: true,
    userOverrodeNarrow: false,
    action: 'collapse',
    suppressFocus: true,
  })

  const stayNarrowOverridden = computeResponsiveSidebarTransition({
    wasNarrow: true,
    nextNarrow: true,
    currentCollapsed: false,
    autoCollapsedByNarrow: false,
    userOverrodeNarrow: true,
    stageFullscreen: false,
  })
  assert.equal(stayNarrowOverridden.action, 'none')
  assert.equal(stayNarrowOverridden.userOverrodeNarrow, true)

  const leaveNarrowAuto = computeResponsiveSidebarTransition({
    wasNarrow: true,
    nextNarrow: false,
    currentCollapsed: true,
    autoCollapsedByNarrow: true,
    userOverrodeNarrow: false,
    stageFullscreen: false,
  })
  assert.equal(leaveNarrowAuto.action, 'restore')
  assert.equal(leaveNarrowAuto.autoCollapsedByNarrow, false)

  const stayDuringFullscreen = computeResponsiveSidebarTransition({
    wasNarrow: false,
    nextNarrow: true,
    currentCollapsed: false,
    autoCollapsedByNarrow: false,
    userOverrodeNarrow: false,
    stageFullscreen: true,
  })
  assert.equal(stayDuringFullscreen.action, 'none')
  assert.equal(stayDuringFullscreen.isNarrow, true)

  // 1. Initial mount at 1024x768 auto-collapses expanded sidebar without stealing focus
  const narrow = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    viewport: { width: 1024, height: 768 },
    initialMode: { route: 'session', workspaceId: 'ws-1', stagePresentation: false },
  })
  assert.equal(narrow.collapsed, true, 'sidebar must auto-collapse on initial mount at <=1200px')
  assert.equal(narrow.bridgedSidebarCollapsed, true)
  assert.equal(narrow.focusLog.length, 0, 'narrow auto-collapse must not steal focus onto toggle button')

  // 2. Manual user expand at 1024px overrides auto-collapse and survives further narrow resizes
  findOne(narrow.tree(), n => 'data-td-sidebar-toggle' in n.props).props.onClick()
  await narrow.flush()
  assert.equal(narrow.collapsed, false)
  narrow.setViewport({ width: 980, height: 768 })
  await narrow.flush()
  assert.equal(narrow.collapsed, false, 'narrow resize must not fight manual user expand override')

  // 3. Expanding to wide (1440px) resets override; returning to narrow (1180px) auto-collapses again; returning to 1440px restores expanded
  narrow.setViewport({ width: 1440, height: 900 })
  await narrow.flush()
  assert.equal(narrow.collapsed, false)
  narrow.focusLog.length = 0
  narrow.setViewport({ width: 1180, height: 768 })
  await narrow.flush()
  assert.equal(narrow.collapsed, true, 'crossing back into <=1200px must auto-collapse again')
  assert.equal(narrow.focusLog.length, 0, 'crossing into <=1200px must suppress toggle focus')
  narrow.setViewport({ width: 1440, height: 900 })
  await narrow.flush()
  assert.equal(narrow.collapsed, false, 'leaving <=1200px after auto-collapse must restore expanded sidebar')

  // 4. User manually collapsed at 1440px -> enters 1024px -> leaves to 1440px stays collapsed
  findOne(narrow.tree(), n => 'data-td-sidebar-toggle' in n.props).props.onClick()
  await narrow.flush()
  assert.equal(narrow.collapsed, true)
  narrow.setViewport({ width: 1024, height: 768 })
  await narrow.flush()
  assert.equal(narrow.collapsed, true)
  narrow.setViewport({ width: 1440, height: 900 })
  await narrow.flush()
  assert.equal(narrow.collapsed, true, 'leaving <=1200px must NOT auto-expand when user had manually collapsed at wide width')

  // 5. Stage Fullscreen coordination: fullscreen hides via root attr without breaking narrow-viewport auto-collapse/restore
  findOne(narrow.tree(), n => 'data-td-sidebar-toggle' in n.props).props.onClick()
  await narrow.flush()
  assert.equal(narrow.collapsed, false)
  narrow.setWorkbenchMode({ stageFullscreen: true })
  await narrow.flush()
  assert.equal(narrow.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), 'on')
  assert.equal(narrow.collapsed, false)
  narrow.setViewport({ width: 1024, height: 768 })
  await narrow.flush()
  narrow.setWorkbenchMode({ stageFullscreen: false })
  await narrow.flush()
  assert.equal(narrow.doc.documentElement.getAttribute('data-phytory-stage-fullscreen'), null)
  narrow.setViewport({ width: 1440, height: 900 })
  await narrow.flush()
  assert.equal(narrow.collapsed, false)
})

test('blank new session (route=session, sessionId=null) must not highlight stale host currentSessionId in outer sidebar (#283)', async (t) => {
  const now = Date.now()
  const sessions = {
    ids: ['sess-stale', 'sess-other'],
    byId: {
      'sess-stale': {
        id: 'sess-stale',
        title: '未命名会话2026-12-02',
        updatedAt: now - 2000,
        cwd: '/tmp/ws-1',
        retainedBy: { mainView: 1 },
      },
      'sess-other': {
        id: 'sess-other',
        title: '实验分析会话',
        updatedAt: now - 1000,
        cwd: '/tmp/ws-1',
      },
    },
  }
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [{ workspaceId: 'ws-1', title: '实验工作区', path: '/tmp/ws-1', sessionIds: ['sess-stale', 'sess-other'] }],
    defaultWorkspaceId: 'ws-1',
    projects: [{ id: 'cv-1', name: '主线画布', archived: false, workspaceId: 'ws-1' }],
    activeProjectId: 'cv-1',
    sessions,
    initialMode: { route: 'session', sessionId: null, workspaceId: 'ws-1', workspaceFilter: 'ws-1' },
  })

  const getActiveSessionRows = () => findAll(
    s.tree(),
    (n) => 'data-td-session' in (n.props ?? {}) && (hasClass(n, 'is-active') || n.props['aria-current'] !== undefined),
  )

  // 1. Blank new session: host currentSessionId points to sess-stale, yet zero session rows may be active
  assert.ok(findOne(s.tree(), (n) => n.props?.['data-td-session'] === 'sess-stale'), 'stale historical session row renders')
  assert.ok(findOne(s.tree(), (n) => n.props?.['data-td-session'] === 'sess-other'), 'other historical session row renders')
  assert.deepEqual(
    getActiveSessionRows().map((n) => n.props['data-td-session']),
    [],
    'zero historical session rows may be highlighted or carry aria-current when workbenchMode.sessionId is null',
  )

  // 2. Clicking an existing historical session sets workbenchMode.sessionId and highlights only that row
  findOne(s.tree(), (n) => n.props?.['data-td-session'] === 'sess-other').props.onClick()
  await s.flush()
  assert.deepEqual(
    getActiveSessionRows().map((n) => n.props['data-td-session']),
    ['sess-other'],
  )
  const otherRow = findOne(s.tree(), (n) => n.props?.['data-td-session'] === 'sess-other')
  const staleRow = findOne(s.tree(), (n) => n.props?.['data-td-session'] === 'sess-stale')
  assert.equal(hasClass(otherRow, 'is-active'), true)
  assert.equal(otherRow.props['aria-current'], 'true')
  assert.equal(hasClass(staleRow, 'is-active'), false)
  assert.equal(staleRow.props['aria-current'], undefined)

  // 3. Returning to a blank new session clears highlights again; binding a persisted session after first message highlights only the new row
  s.setWorkbenchMode({ route: 'session', sessionId: null })
  await s.flush()
  assert.deepEqual(getActiveSessionRows().map((n) => n.props['data-td-session']), [])

  sessions.ids.unshift('sess-new-1')
  sessions.byId['sess-new-1'] = {
    id: 'sess-new-1',
    title: '首条消息新会话',
    updatedAt: now,
    cwd: '/tmp/ws-1',
  }
  s.setWorkbenchMode({ route: 'session', sessionId: 'sess-new-1' })
  await s.flush()
  assert.deepEqual(
    getActiveSessionRows().map((n) => n.props['data-td-session']),
    ['sess-new-1'],
  )
  const newRow = findOne(s.tree(), (n) => n.props?.['data-td-session'] === 'sess-new-1')
  assert.equal(hasClass(newRow, 'is-active'), true)
  assert.equal(newRow.props['aria-current'], 'true')

  // 4. Switching to Canvas Mode or Settings Mode keeps all sidebar session rows unhighlighted
  s.setWorkbenchMode({ route: 'canvas', sessionId: 'sess-new-1' })
  await s.flush()
  assert.deepEqual(getActiveSessionRows().map((n) => n.props['data-td-session']), [])

  s.setWorkbenchMode({ route: 'aux', sessionId: 'sess-new-1', settingsCategory: 'general', settingsSection: 'models' })
  await s.flush()
  assert.deepEqual(getActiveSessionRows().map((n) => n.props['data-td-session']), [])
})

test('host bridge locale sync switches outer sidebar chrome immediately between zh and en and preserves locale across reload (#285)', async t => {
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    includeSettingsSlot: true,
    workspaces: [{ workspaceId: 'ws-1', title: '拟南芥实验室', path: '/tmp/ws-1', sessionIds: ['sess-1'] }],
    projects: [{ id: 'proj-1', name: '信号通路', archived: false, workspaceId: 'ws-1' }],
    sessions: {
      ids: ['sess-1'],
      byId: { 'sess-1': { id: 'sess-1', displayTitle: '文献检索', cwd: '/tmp/ws-1', updatedAt: Date.now() } },
    },
  })

  const navZh = findOne(s.tree(), n => n.tag === 'aside' && 'data-td-sidebar' in n.props)
  assert.equal(navZh?.props['aria-label'], '研究导航')
  assert.match(textOf(s.tree()), /画布/)
  assert.match(textOf(s.tree()), /会话/)
  assert.match(textOf(s.tree()), /登录 \/ 接入模型/)

  // Switch workbench -> host locale to en: outer sidebar chrome switches immediately without reload
  assert.equal(s.hostApi.setLocale('en'), true)
  await s.flush()
  assert.equal(s.locale, 'en')
  assert.equal(s.storage.get(PHYTORY_LOCALE_KEY), 'en')

  const navEn = findOne(s.tree(), n => n.tag === 'aside' && 'data-td-sidebar' in n.props)
  assert.equal(navEn?.props['aria-label'], 'Research navigation')
  const enText = textOf(s.tree())
  assert.doesNotMatch(enText, /All workspaces/)
  assert.match(enText, /Add workspace/)
  assert.match(enText, /Canvases/)
  assert.match(enText, /Sessions/)
  assert.match(enText, /Sign in \/ Connect model/)
  const quickCreateEn = findOne(s.tree(), n => n.props?.['data-td-workspace-quick-create'] === 'ws-1')
  assert.ok(quickCreateEn && /New canvas/.test(quickCreateEn.props['aria-label'] ?? ''), 'expected English New canvas quick-create control')

  // Reloading with persisted storage restores English immediately even if host provisionally starts in zh
  const reloaded = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    includeSettingsSlot: true,
    initialStorage: { [PHYTORY_LOCALE_KEY]: s.storage.get(PHYTORY_LOCALE_KEY) },
    workspaces: [{ workspaceId: 'ws-1', title: '拟南芥实验室', path: '/tmp/ws-1', sessionIds: ['sess-1'] }],
  })
  assert.equal(reloaded.locale, 'en')
  assert.equal(findOne(reloaded.tree(), n => n.tag === 'aside' && 'data-td-sidebar' in n.props)?.props['aria-label'], 'Research navigation')
  assert.match(textOf(reloaded.tree()), /Sign in \/ Connect model/)

  // Switching back to Chinese restores Chinese immediately
  assert.equal(s.hostApi.setLocale('zh'), true)
  await s.flush()
  assert.equal(s.locale, 'zh')
  assert.equal(s.storage.get(PHYTORY_LOCALE_KEY), 'zh')
  assert.equal(findOne(s.tree(), n => n.tag === 'aside' && 'data-td-sidebar' in n.props)?.props['aria-label'], '研究导航')
  assert.match(textOf(s.tree()), /登录 \/ 接入模型/)
})
