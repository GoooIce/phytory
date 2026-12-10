import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_POPOVER_MARGIN,
  DEFAULT_POPOVER_OFFSET,
  computeFloatingPopoverPosition,
  createFloatingPopover,
  readHostThemeAttributes,
} from './client-src/floating-popover.mjs'
import {
  WORKBENCH_PANEL_ID,
  collectProtocolPresets,
  createHostBridge,
  foldLiveCanvasAnswers,
  inferSkillSource,
  localizeHostPreset,
  matchWorkspaceFileReferences,
  normalizeHostSkill,
  normalizeModelCatalogResponse,
  parseExplicitModelTarget,
  resolvePresetForCreate,
  resolveWorkbenchDevOrigin,
} from './client-src/host-bridge.mjs'
import {
  buildAuthorizeUrlWithTheme,
  createModelConnectionComponents,
  createModelConnectionController,
  isMagpieKeySharedWithSibling,
  mergeMagpieModels,
  normalizeMagpieBaseUrl,
  parseManualModelIds,
  resolveAccountCallbackOrigin,
  validateMagpieApiKey,
} from './client-src/model-connection.mjs'
import {
  PHYTORY_THEME_KEY,
  WORKBENCH_LOCALE_DICTS,
  applyHostPhytoryTheme,
  computePresentationCollapseTransition,
  cwdMatchesWorkspace,
  extractArchiveActivity,
  filterSidebarProjectsAndSessions,
  formatActivityLabel,
  formatSidebarUntitledSessionMeta,
  normalizePhytoryTheme,
  rebrandUpstreamLocaleDicts,
  resolveSessionTimeBucket,
  shouldAutoCollapseForPresentation,
} from './client-src/sidebar-shell.mjs'
import {
  DSH_THOUGHTDAG_INJECT,
  HOST_SHELL_CSS_ID,
  createDshThoughtDagPlugin,
} from './client-src/entry.mjs'
import { checkDshClientBundle, compileDshClientBundle } from '../scripts/build_dsh_client.mjs'

const clientCssText = await readFile(new URL('./client-src/client.css', import.meta.url), 'utf8')
const compiledBundleSource = await readFile(new URL('./client.js', import.meta.url), 'utf8')

// ---------------------------------------------------------------------------
// 1. Pure in-process unit tests (zero adapters, zero node:vm)
// ---------------------------------------------------------------------------

test('floating-popover primitive: pure placement geometry, auto flip/clamping, theme inheritance, portal mount, dismissal, focus return, and menu keys', async () => {
  // 1. Collapsed 56px rail -> right-end expands cleanly outside sidebar column
  const railPos = computeFloatingPopoverPosition({
    anchorRect: { left: 10, right: 46, top: 716, bottom: 752, width: 36, height: 36 },
    menuSize: { width: 224, height: 180 },
    viewport: { width: 1024, height: 768 },
    placement: 'right-end',
    offset: 8,
    margin: 8,
  })
  assert.equal(railPos.left, 54)
  assert.equal(railPos.top, 572)
  assert.equal(railPos.placement, 'right-end')
  assert.equal(railPos.flipped, false)
  assert.ok(railPos.left + 224 <= 1024 - 8)
  assert.ok(railPos.top >= 8 && railPos.top + 180 <= 768 - 8)

  // 2. Expanded footer -> top-start renders above trigger
  const footerPos = computeFloatingPopoverPosition({
    anchorRect: { left: 12, right: 268, top: 848, bottom: 884, width: 256, height: 36 },
    menuSize: { width: 256, height: 180 },
    viewport: { width: 1440, height: 900 },
    placement: 'top-start',
    offset: DEFAULT_POPOVER_OFFSET,
    margin: DEFAULT_POPOVER_MARGIN,
  })
  assert.equal(footerPos.left, 12)
  assert.equal(footerPos.top, 662)
  assert.equal(footerPos.placement, 'top-start')
  assert.equal(footerPos.flipped, false)

  // 3. Bottom-end row menu near bottom edge flips upward to top-end
  const flippedUp = computeFloatingPopoverPosition({
    anchorRect: { left: 236, right: 264, top: 700, bottom: 728, width: 28, height: 28 },
    menuSize: { width: 184, height: 220 },
    viewport: { width: 1440, height: 768 },
    placement: 'bottom-end',
    offset: 6,
    margin: 8,
  })
  assert.equal(flippedUp.placement, 'top-end')
  assert.equal(flippedUp.flipped, true)
  assert.equal(flippedUp.top, 474)
  assert.equal(flippedUp.left, 80)

  // 4. Horizontal clamping on narrow viewport (375px) & right-end flip to left-end near right edge
  const clampedX = computeFloatingPopoverPosition({
    anchorRect: { left: 320, right: 365, top: 100, bottom: 132, width: 45, height: 32 },
    menuSize: { width: 224, height: 160 },
    viewport: { width: 375, height: 768 },
    placement: 'bottom-start',
    offset: 6,
    margin: 8,
  })
  assert.equal(clampedX.placement, 'bottom-start')
  assert.equal(clampedX.left, 375 - 8 - 224)
  assert.equal(clampedX.top, 138)

  const flippedLeft = computeFloatingPopoverPosition({
    anchorRect: { left: 960, right: 996, top: 400, bottom: 436, width: 36, height: 36 },
    menuSize: { width: 224, height: 160 },
    viewport: { width: 1024, height: 768 },
    placement: 'right-end',
    offset: 8,
    margin: 8,
  })
  assert.equal(flippedLeft.placement, 'left-end')
  assert.equal(flippedLeft.flipped, true)
  assert.equal(flippedLeft.left, 960 - 8 - 224)

  // 5. Theme attribute reader across all 3 Phytory themes
  const makeThemeDoc = (bodyTheme, darkAttr = false) => ({
    body: {
      getAttribute: (k) => (k === 'data-phytory-theme' ? bodyTheme : null),
      hasAttribute: (k) => (k === 'data-ds-dark-theme' ? darkAttr : false),
    },
    documentElement: { getAttribute: () => null, hasAttribute: () => false },
  })
  assert.deepEqual(readHostThemeAttributes(makeThemeDoc('archival-light', false)), { theme: 'archival-light', isDark: false })
  assert.deepEqual(readHostThemeAttributes(makeThemeDoc('precision-dark', true)), { theme: 'precision-dark', isDark: true })
  assert.deepEqual(readHostThemeAttributes(makeThemeDoc('command-dark', false)), { theme: 'command-dark', isDark: true })

  // 6. Component behavior: portal mount, theme attributes, Escape focus restoration, outside click, resize reposition, menu arrow keys
  const { React, mount } = createTestReact()
  const docListeners = new Map()
  const winListeners = new Map()
  const portalCalls = []
  let activeTheme = 'precision-dark'
  let viewport = { innerWidth: 1024, innerHeight: 768 }
  let anchorBox = { left: 10, right: 46, top: 716, bottom: 752, width: 36, height: 36 }
  const bodyEl = {
    appendChild() {},
    getAttribute: (k) => (k === 'data-phytory-theme' ? activeTheme : null),
    hasAttribute: (k) => k === 'data-ds-dark-theme' && activeTheme !== 'archival-light',
  }
  const mockDoc = {
    body: bodyEl,
    documentElement: { getAttribute: () => activeTheme, hasAttribute: () => false },
    activeElement: null,
    addEventListener(type, fn) {
      const set = docListeners.get(type) ?? new Set()
      set.add(fn)
      docListeners.set(type, set)
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
  }
  const mockWin = {
    get innerWidth() { return viewport.innerWidth },
    get innerHeight() { return viewport.innerHeight },
    addEventListener(type, fn) {
      const set = winListeners.get(type) ?? new Set()
      set.add(fn)
      winListeners.set(type, set)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
  }
  const mockReactDOM = {
    createPortal(node, container) {
      portalCalls.push({ container })
      return React.createElement('portal-host', { 'data-portal-target': container === bodyEl ? 'body' : 'other' }, node)
    },
  }

  const { FloatingPopover } = createFloatingPopover({
    React,
    ReactDOM: mockReactDOM,
    doc: mockDoc,
    win: mockWin,
  })

  const closeReasons = []
  let setOpenExternal = null
  let setTickExternal = null
  const Harness = () => {
    const [open, setOpen] = React.useState(true)
    const [, setTick] = React.useState(0)
    setOpenExternal = setOpen
    setTickExternal = setTick
    const anchorRef = React.useRef(null)
    return React.createElement(
      'div',
      null,
      React.createElement('button', {
        ref: (el) => {
          if (el) {
            el.getBoundingClientRect = () => anchorBox
            el.contains = (target) => target === el
          }
          anchorRef.current = el
        },
        type: 'button',
        'data-test-trigger': '',
      }, 'Trigger'),
      React.createElement(
        FloatingPopover,
        {
          open,
          anchorRef,
          onClose: (reason) => { closeReasons.push(reason); setOpen(false) },
          placement: 'right-end',
          offset: 8,
          estimatedWidth: 224,
          estimatedHeight: 160,
          role: 'menu',
          'data-test-menu': '',
        },
        React.createElement('button', { type: 'button', role: 'menuitem', 'data-item': '1' }, 'First'),
        React.createElement('button', { type: 'button', role: 'menuitem', 'data-item': '2' }, 'Second'),
      ),
    )
  }

  const view = mount(() => React.createElement(Harness))
  await view.flush()

  assert.ok(portalCalls.length >= 1 && portalCalls[0].container === bodyEl, 'must mount via ReactDOM.createPortal into document.body')
  const popoverNode = findOne(view.tree(), n => 'data-test-menu' in n.props)
  assert.ok(popoverNode)
  assert.equal(popoverNode.props['data-phytory-theme'], 'precision-dark')
  assert.equal(popoverNode.props['data-ds-dark-theme'], '')
  assert.equal(popoverNode.props['data-placement'], 'right-end')
  assert.equal(popoverNode.props.style.left, '54px')
  assert.equal(popoverNode.props.style.top, '592px')

  // Escape closes and returns focus to trigger
  let prevented = false
  for (const fn of docListeners.get('keydown') ?? []) {
    fn({ key: 'Escape', preventDefault() { prevented = true }, stopPropagation() {} })
  }
  await view.flush()
  assert.equal(prevented, true)
  assert.deepEqual(closeReasons, ['escape'])
  assert.equal(findOne(view.tree(), n => 'data-test-menu' in n.props), null)
  assert.ok(view.focusLog.some(el => 'data-test-trigger' in el.props), 'Escape must return focus to anchor trigger')

  // Reopen under command-dark and verify outside pointerdown dismisses without stealing focus
  activeTheme = 'command-dark'
  view.focusLog.length = 0
  setOpenExternal(true)
  await view.flush()
  const reopened = findOne(view.tree(), n => 'data-test-menu' in n.props)
  assert.equal(reopened.props['data-phytory-theme'], 'command-dark')

  const outsideTarget = { tag: 'div' }
  for (const fn of docListeners.get('pointerdown') ?? []) {
    fn({ target: outsideTarget })
  }
  await view.flush()
  assert.deepEqual(closeReasons, ['escape', 'outside'])
  assert.equal(findOne(view.tree(), n => 'data-test-menu' in n.props), null)
  assert.equal(view.focusLog.length, 0, 'outside pointerdown must not steal focus back to trigger')

  // Reopen and verify window resize recalculates position
  setOpenExternal(true)
  await view.flush()
  anchorBox = { left: 10, right: 46, top: 616, bottom: 652, width: 36, height: 36 }
  for (const fn of winListeners.get('resize') ?? []) fn()
  await view.flush()
  const resized = findOne(view.tree(), n => 'data-test-menu' in n.props)
  assert.equal(resized.props.style.top, '492px')

  // Switching dark -> light while open immediately clears stale data-ds-dark-theme
  activeTheme = 'archival-light'
  setTickExternal(n => n + 1)
  await view.flush()
  const switchedLight = findOne(view.tree(), n => 'data-test-menu' in n.props)
  assert.equal(switchedLight.props['data-phytory-theme'], 'archival-light')
  assert.equal('data-ds-dark-theme' in switchedLight.props, false, 'switching dark -> light must clear data-ds-dark-theme immediately')

  // Tab and scrollBehavior="close" + menu arrow-key navigation
  const closeOnScrollReasons = []
  const menuScrollDocListeners = new Map()
  const menuScrollWinListeners = new Map()
  const focusableItems = [
    { tag: 'button', disabled: false, getAttribute: () => null, focusCount: 0, focus() { this.focusCount += 1; menuScrollDoc.activeElement = this } },
    { tag: 'button', disabled: false, getAttribute: () => null, focusCount: 0, focus() { this.focusCount += 1; menuScrollDoc.activeElement = this } },
  ]
  const menuScrollDoc = {
    body: bodyEl,
    documentElement: { getAttribute: () => 'archival-light', hasAttribute: () => false },
    activeElement: focusableItems[0],
    addEventListener(type, fn) {
      const set = menuScrollDocListeners.get(type) ?? new Set()
      set.add(fn)
      menuScrollDocListeners.set(type, set)
    },
    removeEventListener(type, fn) { menuScrollDocListeners.get(type)?.delete(fn) },
  }
  const menuScrollWin = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener(type, fn) {
      const set = menuScrollWinListeners.get(type) ?? new Set()
      set.add(fn)
      menuScrollWinListeners.set(type, set)
    },
    removeEventListener(type, fn) { menuScrollWinListeners.get(type)?.delete(fn) },
  }
  const { FloatingPopover: ScrollClosePopover } = createFloatingPopover({
    React,
    ReactDOM: mockReactDOM,
    doc: menuScrollDoc,
    win: menuScrollWin,
  })
  const ScrollHarness = () => {
    const [open, setOpen] = React.useState(true)
    const anchorRef = React.useRef({ getBoundingClientRect: () => ({ left: 20, right: 56, top: 100, bottom: 132, width: 36, height: 32 }) })
    return React.createElement(
      ScrollClosePopover,
      {
        open,
        anchorRef,
        onClose: (reason) => { closeOnScrollReasons.push(reason); setOpen(false) },
        scrollBehavior: 'close',
        role: 'menu',
        'data-scroll-menu': '',
      },
      React.createElement('button', { type: 'button', role: 'menuitem' }, 'One'),
    )
  }
  const scrollView = mount(() => React.createElement(ScrollHarness))
  await scrollView.flush()
  const popHost = findOne(scrollView.tree(), n => 'data-scroll-menu' in n.props)
  popHost.querySelectorAll = () => focusableItems
  for (const fn of menuScrollDocListeners.get('keydown') ?? []) {
    fn({ key: 'ArrowDown', preventDefault() {} })
  }
  assert.equal(focusableItems[1].focusCount, 1, 'ArrowDown must advance focus to next menuitem')
  for (const fn of menuScrollDocListeners.get('keydown') ?? []) {
    fn({ key: 'Home', preventDefault() {} })
  }
  assert.equal(focusableItems[0].focusCount, 1, 'Home must move focus to first menuitem')
  for (const fn of menuScrollWinListeners.get('scroll') ?? []) {
    fn({ target: { tag: 'main' } })
  }
  await scrollView.flush()
  assert.deepEqual(closeOnScrollReasons, ['scroll'])
  scrollView.unmount()

  view.unmount()
})

test('floating-popover stack: composite dialog keeps Tab open, nested menu isolates pointerdown/Escape, and editable input/open modal suppress outer dismiss', async () => {
  const hostContains = (root, target) => {
    if (!root || !target) return false
    if (root === target) return true
    for (const child of root.children ?? []) {
      if (child && typeof child === 'object' && child.$$host && hostContains(child, target)) return true
    }
    return false
  }
  const { React, mount } = createTestReact({
    onHostNode(node) {
      node.tagName = String(node.tag || '').toUpperCase()
      node.contains = (target) => hostContains(node, target)
    },
  })
  const docListeners = new Map()
  const winListeners = new Map()
  let modalOpen = false
  const bodyEl = {
    appendChild() {},
    getAttribute: () => 'archival-light',
    hasAttribute: () => false,
  }
  const mockDoc = {
    body: bodyEl,
    documentElement: { getAttribute: () => 'archival-light', hasAttribute: () => false },
    activeElement: null,
    querySelector: (sel) => (sel === 'dialog[open]' && modalOpen ? { tag: 'dialog' } : null),
    addEventListener(type, fn) {
      const set = docListeners.get(type) ?? new Set()
      set.add(fn)
      docListeners.set(type, set)
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
  }
  const mockWin = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(type, fn) {
      const set = winListeners.get(type) ?? new Set()
      set.add(fn)
      winListeners.set(type, set)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
  }
  const mockReactDOM = {
    createPortal(node) { return node },
  }
  const { FloatingPopover } = createFloatingPopover({
    React,
    ReactDOM: mockReactDOM,
    doc: mockDoc,
    win: mockWin,
  })

  const reasons = []
  let setChildOpenExternal = null
  const NestedHarness = () => {
    const [parentOpen, setParentOpen] = React.useState(true)
    const [childOpen, setChildOpen] = React.useState(true)
    setChildOpenExternal = setChildOpen
    const parentAnchor = React.useRef({ getBoundingClientRect: () => ({ left: 12, right: 268, top: 64, bottom: 98, width: 256, height: 34 }) })
    const childAnchor = React.useRef({ getBoundingClientRect: () => ({ left: 230, right: 258, top: 140, bottom: 168, width: 28, height: 28 }) })
    return React.createElement(
      'div',
      null,
      React.createElement(
        FloatingPopover,
        {
          open: parentOpen,
          anchorRef: parentAnchor,
          onClose: (reason) => { reasons.push(`parent:${reason}`); setParentOpen(false) },
          role: 'dialog',
          'data-parent-pop': '',
        },
        React.createElement('input', { 'data-inline-input': '' }),
      ),
      React.createElement(
        FloatingPopover,
        {
          open: childOpen,
          anchorRef: childAnchor,
          onClose: (reason) => { reasons.push(`child:${reason}`); setChildOpen(false) },
          role: 'menu',
          'data-child-pop': '',
        },
        React.createElement('button', { type: 'button', role: 'menuitem', 'data-child-item': '' }, 'Rename'),
      ),
    )
  }

  const view = mount(() => React.createElement(NestedHarness))
  await view.flush()

  const childItem = findOne(view.tree(), n => 'data-child-item' in n.props)

  // 1. Clicking inside child menu must NOT dismiss parent composite popover
  for (const fn of [...(docListeners.get('pointerdown') ?? [])]) {
    fn({ target: childItem })
  }
  await view.flush()
  assert.deepEqual(reasons, [], 'pointerdown inside nested child popover must not dismiss parent')

  // 2. Escape closes ONLY the topmost child menu, leaving parent open
  for (const fn of [...(docListeners.get('keydown') ?? [])]) {
    fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  }
  await view.flush()
  assert.deepEqual(reasons, ['child:escape'])
  assert.ok(findOne(view.tree(), n => 'data-parent-pop' in n.props), 'parent popover must stay open after child Escape')

  // 3. Tab inside composite dialog popover (role="dialog") must NOT dismiss it
  for (const fn of [...(docListeners.get('keydown') ?? [])]) {
    fn({ key: 'Tab' })
  }
  await view.flush()
  assert.deepEqual(reasons, ['child:escape'], 'Tab must not close composite role="dialog" popover')

  // 4. Escape from an editable <input> inside the popover must not close the popover
  const liveInputNode = findOne(view.tree(), n => 'data-inline-input' in n.props)
  for (const fn of [...(docListeners.get('keydown') ?? [])]) {
    fn({ key: 'Escape', target: liveInputNode, preventDefault() {}, stopPropagation() {} })
  }
  await view.flush()
  assert.deepEqual(reasons, ['child:escape'], 'Escape inside inline rename input must let input cancel rename first')

  // 5. While a native modal <dialog open> is active, Escape and dialog clicks must not dismiss popover
  modalOpen = true
  for (const fn of [...(docListeners.get('keydown') ?? [])]) {
    fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  }
  for (const fn of [...(docListeners.get('pointerdown') ?? [])]) {
    fn({ target: { closest: (sel) => (sel === 'dialog' ? { tag: 'dialog' } : null) } })
  }
  await view.flush()
  assert.deepEqual(reasons, ['child:escape'], 'active native modal dialog must suppress popover Escape/outside dismiss')

  // 6. Once modal is closed, Escape dismisses the parent popover cleanly
  modalOpen = false
  for (const fn of [...(docListeners.get('keydown') ?? [])]) {
    fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  }
  await view.flush()
  assert.deepEqual(reasons, ['child:escape', 'parent:escape'])
  assert.equal(findOne(view.tree(), n => 'data-parent-pop' in n.props), null)
  void setChildOpenExternal
  view.unmount()
})

test('host-bridge pure helpers: stream folding, preset resolution, model catalog, skill source, file matching, dev origin', () => {
  const chunk = (turn, attemptId, value) => ({
    type: 'transient',
    event: { type: 'assistant/live-chunk', data: { turn, step: 1, attemptId, chunk: value } },
  })
  const folded = foldLiveCanvasAnswers('s-1', [
    chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '首段' }),
    chunk(7, 'a', { type: 'reasoning-delta', index: 1, text: '不可展示' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '补充' }),
  ])
  assert.deepEqual(folded, [{ sessionId: 's-1', turn: 7, step: 1, attemptId: 'a', text: '首段补充' }])

  const settled = foldLiveCanvasAnswers('s-1', [
    chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '已提交的片段' }),
    { type: 'event', event: { type: 'assistant/message', data: { turn: 7, step: 1 } } },
  ])
  assert.deepEqual(settled, [])

  assert.deepEqual(
    collectProtocolPresets([{ protocolPresets: { 'investigation.v1': 'dom-inv', blank: '  ' } }]),
    { 'investigation.v1': 'dom-inv' },
  )
  assert.equal(localizeHostPreset({ id: 'standard', name: 'standard', description: '', isDefault: true }).name, '标准模式')
  assert.equal(localizeHostPreset({ id: 'ptc', name: 'dsh 通用模式', description: '' }).name, 'PTC 模式')
  assert.equal(localizeHostPreset({ id: 'custom', name: '自定义', description: '说明' }).name, '自定义')

  assert.equal(resolvePresetForCreate({ agentPreset: 'default' }), undefined)
  assert.equal(resolvePresetForCreate({ agentPreset: 'custom-mode' }), 'custom-mode')
  assert.equal(resolvePresetForCreate({ protocol: 'investigation.v1', compareExplanations: true }, { 'investigation.v1:compare': 'cmp' }), 'cmp')
  assert.equal(resolvePresetForCreate(undefined), 'standard')

  assert.deepEqual(parseExplicitModelTarget('deepseek::deepseek-reasoner'), { provider: 'deepseek', modelId: 'deepseek-reasoner' })
  assert.deepEqual(parseExplicitModelTarget('harness/agent/openai/gpt-4o'), { provider: 'openai', modelId: 'gpt-4o' })
  assert.equal(parseExplicitModelTarget('harness/agent'), null)

  const catalog = normalizeModelCatalogResponse({
    groups: [
      { id: 'ds', name: 'DeepSeek', models: [{ id: 'r1', name: 'R1', reasoning: { efforts: ['low', { id: 'high', name: 'High' }], defaultEffort: 'high' } }] },
    ],
    default: { provider: 'ds', model: 'r1', reasoningEffort: 'high' },
  })
  assert.equal(catalog.models[0].id, 'ds::r1')
  assert.deepEqual(catalog.models[0].efforts, ['low', 'high'])
  assert.deepEqual(catalog.default, { provider: 'ds', model: 'r1', reasoningEffort: 'high' })

  assert.equal(inferSkillSource('/Users/example/.dsh/skills/a/SKILL.md'), 'user-dsh')
  assert.equal(inferSkillSource('/Users/example/.agents/skills/a/SKILL.md'), 'user-agents')
  assert.equal(inferSkillSource('/repo/.dsh/skills/a/SKILL.md'), 'project-dsh')
  assert.equal(inferSkillSource('/repo/.agents/skills/a/SKILL.md'), 'project-agents')
  assert.equal(normalizeHostSkill({ name: 's1', path: '/repo/.dsh/skills/s1/SKILL.md', modelInvocable: false }).source, 'project-dsh')

  assert.deepEqual(
    matchWorkspaceFileReferences([{ path: 'data/a.csv', kind: 'file' }, { path: 'data/a.csv', kind: 'directory' }], 'a.csv', false),
    { status: 'matched', workspacePath: 'data/a.csv', candidates: ['data/a.csv'] },
  )
  assert.deepEqual(
    matchWorkspaceFileReferences([{ path: 'x/dup.csv', kind: 'file' }, { path: 'y/dup.csv', kind: 'file' }], 'dup.csv', false),
    { status: 'ambiguous', candidates: ['x/dup.csv', 'y/dup.csv'] },
  )

  assert.equal(resolveWorkbenchDevOrigin({ storage: { getItem: () => 'on' } }), 'http://127.0.0.1:5173')
  assert.equal(resolveWorkbenchDevOrigin({ storage: { getItem: () => 'off' }, transport: { workbenchDevOrigin: 'http://localhost:5173' } }), null)
  assert.equal(resolveWorkbenchDevOrigin({ transport: { workbenchDevOrigin: 'https://evil.example' } }), null)
})

test('model-connection pure validators: URL, API key, manual IDs, tuning-preserving merge, loopback origin, sibling key check', () => {
  assert.equal(normalizeMagpieBaseUrl(' http://127.0.0.1:3425/v1 '), 'http://127.0.0.1:3425/v1')
  assert.equal(normalizeMagpieBaseUrl('https://relay.example.com/v1'), 'https://relay.example.com/v1')
  assert.equal(normalizeMagpieBaseUrl('ftp://example.com'), null)
  assert.equal(normalizeMagpieBaseUrl(''), null)

  assert.deepEqual(validateMagpieApiKey('sk-valid-123'), { ok: true, value: 'sk-valid-123' })
  assert.equal(validateMagpieApiKey('').empty, true)
  assert.equal(validateMagpieApiKey('sk with space').ok, false)
  assert.equal(validateMagpieApiKey('"sk-quoted"').ok, false)
  assert.equal(validateMagpieApiKey('MAGPIE_API_KEY=sk-123').ok, false)

  assert.deepEqual(parseManualModelIds('m1, m2\nm1, m3'), ['m1', 'm2', 'm3'])

  const merged = mergeMagpieModels({
    discovered: [
      { id: 'group/never-stuck', name: 'Never Stuck', contextWindow: 128000, inputModalities: ['text', 'image'] },
      { id: 'auto/glm-5.3', name: 'GLM 5.3' },
    ],
    existingModels: [
      { id: 'group/never-stuck', name: '永不卡住', reasoningEfforts: { high: 'high' } },
    ],
  })
  assert.deepEqual(merged[0].reasoningEfforts, { high: 'high' })
  assert.equal(merged[0].name, '永不卡住')
  assert.equal(merged[0].contextWindow, 128000)
  assert.equal(merged[1].id, 'auto/glm-5.3')

  const manualMerged = mergeMagpieModels({
    existingModels: [{ id: 'm-a', reasoningEfforts: { low: 'low' } }],
    manualIds: ['m-a', 'm-b'],
  })
  assert.deepEqual(manualMerged, [{ id: 'm-a', reasoningEfforts: { low: 'low' } }, { id: 'm-b' }])

  assert.equal(
    resolveAccountCallbackOrigin({ streamBaseUrl: 'http://127.0.0.1:45678/stream', locationOrigin: 'phytory-app://app' }),
    'http://127.0.0.1:45678',
  )
  assert.equal(
    resolveAccountCallbackOrigin({ streamBaseUrl: 'https://remote.example/stream', locationOrigin: 'http://127.0.0.1:3080' }),
    'http://127.0.0.1:3080',
  )
  assert.equal(
    buildAuthorizeUrlWithTheme('https://platform.deepseek.com/dsh/authorize?state=abc', 'dark'),
    'https://platform.deepseek.com/dsh/authorize?state=abc&theme=dark',
  )

  assert.equal(
    isMagpieKeySharedWithSibling(
      { magpie: { apiKeyEnv: 'MAGPIE_GATEWAY_KEY' }, 'magpie-responses': { apiKeyEnv: 'MAGPIE_GATEWAY_KEY' } },
      'MAGPIE_GATEWAY_KEY',
    ),
    true,
  )
  assert.equal(isMagpieKeySharedWithSibling({ magpie: { apiKeyEnv: 'MAGPIE_API_KEY' } }, 'MAGPIE_API_KEY'), false)
})

test('sidebar-shell pure helpers: 3-theme sync, Presentation Mode transitions, workspace filtering, archive activity, locale rebrand', () => {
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

  assert.equal(shouldAutoCollapseForPresentation({ route: 'session', stagePresentation: true }), true)
  assert.equal(shouldAutoCollapseForPresentation({ route: 'atlas-viewer', stagePresentation: true }), true)
  assert.equal(shouldAutoCollapseForPresentation({ route: 'canvas', stagePresentation: true }), false)
  assert.equal(shouldAutoCollapseForPresentation({ route: 'aux', stagePresentation: true }), false)

  const enter = computePresentationCollapseTransition({
    wasPresenting: false,
    nextPresenting: true,
    currentCollapsed: false,
    collapsedBeforePresentation: null,
  })
  assert.deepEqual(enter, { stagePresenting: true, collapsedBeforePresentation: false, action: 'collapse', suppressFocus: true })

  const exitRestore = computePresentationCollapseTransition({
    wasPresenting: true,
    nextPresenting: false,
    currentCollapsed: true,
    collapsedBeforePresentation: false,
  })
  assert.deepEqual(exitRestore, { stagePresenting: false, collapsedBeforePresentation: null, action: 'restore', suppressFocus: false })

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

  const filtered = filterSidebarProjectsAndSessions({
    projects: [
      { id: 'c1', name: 'Alpha', archived: false, workspaceId: 'ws-1' },
      { id: 'c2', name: 'Beta', archived: false, workspaceId: 'ws-2' },
      { id: 'cu', name: 'Unbound', archived: false, workspaceId: null },
      { id: 'ca1', name: 'Archived Alpha', archived: true, workspaceId: 'ws-1' },
      { id: 'cau', name: 'Archived Unbound', archived: true, workspaceId: null },
    ],
    sessions: {
      ids: ['s1', 's2', 'sub'],
      byId: {
        s1: { id: 's1', title: 'One', updatedAt: 2, cwd: '/ws/1' },
        s2: { id: 's2', title: 'Two', updatedAt: 1, cwd: '/ws/2' },
        sub: { id: 'sub', title: 'Sub', origin: 'subagent', updatedAt: 3, cwd: '/ws/1' },
      },
    },
    workspaces: [{ workspaceId: 'ws-1', title: 'W1', path: '/ws/1', sessionIds: ['s1'] }],
    defaultWorkspaceId: 'ws-1',
    associations: { status: 'ready', items: [] },
  })
  assert.deepEqual(filtered.projectRows.map(p => p.id), ['c1'], 'concrete workspace scope must list only bound canvases in projectRows')
  assert.deepEqual(filtered.unboundProjectRows.map(p => p.id), ['cu'], 'concrete workspace scope must separate unbound canvases into unboundProjectRows')
  assert.deepEqual(filtered.archivedCanvasRows.map(p => p.id), ['ca1'])
  assert.deepEqual(filtered.restRows.map(s => s.id), ['s1'])

  const allScopeFiltered = filterSidebarProjectsAndSessions({
    projects: [
      { id: 'c1', name: 'Alpha', archived: false, workspaceId: 'ws-1' },
      { id: 'c2', name: 'Beta', archived: false, workspaceId: 'ws-2' },
      { id: 'cu', name: 'Unbound', archived: false, workspaceId: null },
      { id: 'cau', name: 'Archived Unbound', archived: true, workspaceId: null },
    ],
    sessions: { ids: ['s1', 's2'], byId: { s1: { id: 's1', title: 'One', updatedAt: 2, cwd: '/ws/1' }, s2: { id: 's2', title: 'Two', updatedAt: 1, cwd: '/ws/2' } } },
    workspaces: [{ workspaceId: 'ws-1', title: 'W1', path: '/ws/1', sessionIds: ['s1'] }],
    defaultWorkspaceId: 'ws-1',
    workspaceFilter: '',
    userSelectedWorkspaceFilter: true,
    associations: { status: 'ready', items: [] },
  })
  assert.deepEqual(allScopeFiltered.projectRows.map(p => p.id), ['c1', 'c2', 'cu'], '全部工作区 keeps all non-archived canvases together in projectRows')
  assert.deepEqual(allScopeFiltered.unboundProjectRows, [])
  assert.deepEqual(allScopeFiltered.archivedCanvasRows.map(p => p.id), ['cau'])

  const concreteSearchFiltered = filterSidebarProjectsAndSessions({
    projects: [
      { id: 'c1', name: 'Alpha', archived: false, workspaceId: 'ws-1' },
      { id: 'cu', name: 'Unbound Match', archived: false, workspaceId: null },
    ],
    sessions: { ids: [], byId: {} },
    workspaces: [{ workspaceId: 'ws-1', title: 'W1', path: '/ws/1', sessionIds: [] }],
    defaultWorkspaceId: 'ws-1',
    searchQuery: 'Match',
    associations: { status: 'ready', items: [] },
  })
  assert.deepEqual(concreteSearchFiltered.projectRows, [])
  assert.deepEqual(concreteSearchFiltered.unboundProjectRows.map(p => p.id), ['cu'])
})

// ---------------------------------------------------------------------------
// 2. Host Execution & Workspace Bridge direct adapter tests (no node:vm)
// ---------------------------------------------------------------------------

function makeBridgeFixture(initialPreset = 'standard', overrides = {}) {
  const calls = []
  let entries = []
  let eventListener
  const eventSource = {
    getSnapshot: () => ({ entries }),
    subscribe(listener) {
      eventListener = listener
      return () => { eventListener = undefined }
    },
  }
  let preset = initialPreset
  let admissionOk = true
  const sessionId = 'session-1'
  const requestId = 'native-request-1'
  const session = {
    projections: { faceOf: () => ({ getSnapshot: () => preset }) },
    getSnapshot: () => ({ openState: 'ready', running: false, removed: false }),
    subscribe: () => () => {},
    beginSubmission(value) {
      calls.push({ kind: 'begin', value: structuredClone(value) })
      return { requestId, abandon() { calls.push({ kind: 'abandon' }) } }
    },
    async prompt(parts, mode, attachments, id) {
      calls.push({ kind: 'prompt', parts: structuredClone(parts), mode, attachments, id })
      return { ok: true }
    },
  }
  const bridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      create(value) { calls.push({ kind: 'create', value: structuredClone(value) }); return sessionId },
      retain() { return { ready: Promise.resolve({ session, eventSource }), release() { calls.push({ kind: 'release' }) } } },
      ...(overrides.sessions ?? {}),
    },
    uiSession: overrides.uiSession ?? { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    uiWorkspace: overrides.uiWorkspace ?? null,
    workspaces: overrides.workspaces ?? null,
    layout: overrides.layout ?? {},
    getRemoteSession: overrides.getRemoteSession ?? (() => null),
    getRemotePresets: overrides.getRemotePresets ?? (() => null),
    getRemoteSkills: overrides.getRemoteSkills ?? (() => null),
    getRemoteFileRefs: overrides.getRemoteFileRefs ?? (() => null),
    fetchImpl: overrides.fetchImpl ?? (async (url, options) => {
      if (url === '/thoughtdag/api/research-tasks/admit') {
        calls.push({ kind: 'admit', url, body: JSON.parse(options.body) })
        return { ok: admissionOk, status: admissionOk ? 200 : 409 }
      }
      return { ok: false, status: 404, async json() { return {} } }
    }),
  })
  return {
    bridge,
    api: bridge.canvasExecution,
    calls,
    sessionId,
    requestId,
    setPreset(value) { preset = value },
    rejectAdmission() { admissionOk = false },
    events(value) { entries = value; eventListener?.() },
  }
}

test('native observer exposes only real text deltas from its session and stops after release', async () => {
  const f = makeBridgeFixture()
  const snapshots = []
  const observer = await f.api.observe(f.sessionId, value => snapshots.push(value))
  const chunk = (turn, attemptId, value) => ({
    type: 'transient',
    event: { type: 'assistant/live-chunk', data: { turn, step: 1, attemptId, chunk: value } },
  })
  f.events([
    chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '首段' }),
    chunk(7, 'a', { type: 'reasoning-delta', index: 1, text: '不可展示' }),
  ])
  assert.deepEqual(snapshots.at(-1).liveAnswers, [
    { sessionId: f.sessionId, turn: 7, step: 1, attemptId: 'a', text: '首段' },
  ])
  f.events([
    chunk(7, 'a', { type: 'block-start', index: 0, blockType: 'text' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '首段' }),
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '第二段' }),
    chunk(7, 'a', { type: 'block-end', index: 0, block: { type: 'text', text: '首段第二段' } }),
  ])
  assert.equal(snapshots.at(-1).liveAnswers[0].text, '首段第二段')
  f.events([
    chunk(7, 'a', { type: 'text-delta', index: 0, text: '已提交的片段' }),
    { type: 'event', event: { type: 'assistant/message', data: { turn: 7, step: 1 } } },
  ])
  assert.deepEqual(snapshots.at(-1).liveAnswers, [])
  observer.release()
  const count = snapshots.length
  f.events([chunk(7, 'a', { type: 'text-delta', index: 0, text: '不可投递' })])
  assert.equal(snapshots.length, count)
})

test('native session creation defaults to standard without domain extensions and resolves extension protocolPresets', async () => {
  const f = makeBridgeFixture()
  for (const [options, expected] of [
    [{ protocol: 'research-consultation.v1', researchTask: true }, 'standard'],
    [{ protocol: 'research-opportunity.v1' }, 'standard'],
    [{ protocol: 'investigation.v1' }, 'standard'],
    [{ protocol: 'investigation.v1', compareExplanations: true }, 'standard'],
    [{ researchTask: true }, 'standard'],
    [undefined, 'standard'],
  ]) {
    await f.api.create(options)
    assert.equal(f.calls.at(-1).value.agentPreset, expected)
  }

  const extFixture = makeBridgeFixture('standard', {
    fetchImpl: async (url) => {
      if (url === '/thoughtdag/api/workbench/extensions') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              extensions: [{
                id: 'example-domain',
                name: 'Example Domain',
                protocolPresets: {
                  'investigation.v1': 'domain-investigation',
                  'investigation.v1:compare': 'domain-comparison',
                  researchTask: 'domain-research',
                  default: 'domain-default',
                },
              }],
            }
          },
        }
      }
      return { ok: false, status: 404, async json() { return {} } }
    },
  })
  const fallback = await extFixture.api.listPresets()
  assert.deepEqual(fallback.map(p => p.id), ['standard'])
  assert.equal(fallback[0].name, '标准模式')

  const registered = await extFixture.api.getRegisteredPresets()
  assert.equal(registered.protocolPresets['investigation.v1'], 'domain-investigation')
  await extFixture.api.create({ protocol: 'investigation.v1' })
  assert.equal(extFixture.calls.at(-1).value.agentPreset, 'domain-investigation')
  await extFixture.api.create({ protocol: 'investigation.v1', compareExplanations: true })
  assert.equal(extFixture.calls.at(-1).value.agentPreset, 'domain-comparison')
  await extFixture.api.create({ researchTask: true })
  assert.equal(extFixture.calls.at(-1).value.agentPreset, 'domain-research')
  await extFixture.api.create(undefined)
  assert.equal(extFixture.calls.at(-1).value.agentPreset, 'domain-default')
})

test('preset guard, failed admission abandon, and investigation protocol field preservation', async () => {
  const wrong = makeBridgeFixture('other-preset')
  const wrongObs = await wrong.api.observe(wrong.sessionId, () => {})
  await assert.rejects(
    wrongObs.submit('prompt', async () => {}, { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }),
    /preset/,
  )
  assert.deepEqual(wrong.calls, [])
  wrongObs.release()

  const denied = makeBridgeFixture('standard')
  denied.rejectAdmission()
  const deniedObs = await denied.api.observe(denied.sessionId, () => {})
  await assert.rejects(
    deniedObs.submit('prompt', async () => {}, { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }),
    /409/,
  )
  assert.deepEqual(denied.calls.map(call => call.kind), ['begin', 'admit', 'abandon'])
  deniedObs.release()

  const ok = makeBridgeFixture('standard')
  const okObs = await ok.api.observe(ok.sessionId, () => {})
  const task = { protocol: 'investigation.v1', taskId: 'task-1', maxCalls: 3, deadlineMs: 10000, datasetVersion: 'ds1' }
  const result = await okObs.submit('original prompt', async id => { ok.calls.push({ kind: 'before', id }) }, task)
  assert.equal(result.accepted, true)
  assert.deepEqual(ok.calls.map(call => call.kind), ['begin', 'before', 'admit', 'prompt'])
  assert.deepEqual(ok.calls.find(call => call.kind === 'admit').body, {
    ...task,
    promptText: 'original prompt',
    sessionId: ok.sessionId,
    requestId: ok.requestId,
  })
  okObs.release()
})

test('canvasExecution.listSkills prefers /thoughtdag/api/skills and falls back to remote.skills preserving source/path/modelInvocable', async () => {
  const fetchCalls = []
  let fetchMode = 'ok'
  const remoteSkills = {
    async list({ sessionId }) {
      return {
        ok: true,
        value: {
          skills: [
            { name: 'paper-plot', description: '期刊排版图', path: '/repo/.dsh/skills/paper-plot/SKILL.md', modelInvocable: false },
            { name: 'external-global', description: `session:${sessionId}`, path: '/Users/dev/.agents/skills/external-global/SKILL.md', modelInvocable: true },
          ],
        },
      }
    },
  }
  const { api } = makeBridgeFixture('standard', {
    getRemoteSkills: () => remoteSkills,
    fetchImpl: async (url, options) => {
      fetchCalls.push({ url, options })
      if (fetchMode === 'ok') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              skills: [{
                name: 'ask-phytory',
                description: '禾络技能入口路由',
                source: 'project-dsh',
                path: '/ws/one/.dsh/skills/ask-phytory/SKILL.md',
                modelInvocable: false,
              }],
            }
          },
        }
      }
      return { ok: false, status: 503, async json() { return { error: 'unavailable' } } }
    },
  })

  const fromRoute = await api.listSkills({ workspaceId: 'ws-1' })
  assert.equal(fetchCalls[0].url, '/thoughtdag/api/skills?workspaceId=ws-1')
  assert.deepEqual(fromRoute, [{
    name: 'ask-phytory',
    description: '禾络技能入口路由',
    source: 'project-dsh',
    path: '/ws/one/.dsh/skills/ask-phytory/SKILL.md',
    modelInvocable: false,
  }])

  await api.listSkills('sess-legacy')
  assert.equal(fetchCalls[1].url, '/thoughtdag/api/skills?sessionId=sess-legacy')

  fetchMode = 'fail'
  const fallback = await api.listSkills({ sessionId: 'sess-fb' })
  assert.deepEqual(fallback, [
    { name: 'paper-plot', description: '期刊排版图', source: 'project-dsh', path: '/repo/.dsh/skills/paper-plot/SKILL.md', modelInvocable: false },
    { name: 'external-global', description: 'session:sess-fb', source: 'user-agents', path: '/Users/dev/.agents/skills/external-global/SKILL.md', modelInvocable: true },
  ])
})

test('canvasExecution.create passes custom cwd and bridges streamEvents and subagents without materials HTTP methods', async () => {
  const sessionCreates = []
  const { bridge, api } = makeBridgeFixture('standard', {
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }) },
      create(opts) { sessionCreates.push(structuredClone(opts)); return 'sess-cwd-1' },
      retain: () => ({ ready: Promise.resolve({}), release() {} }),
    },
    fetchImpl: async (url) => {
      if (url.startsWith('/thoughtdag/api/session-events/')) {
        return { ok: true, status: 200, async json() { return { sessionId: 'sess-cwd-1', events: [{ seq: 3, type: 'step/start' }], nextSeq: 3, totalTokens: 42000, smartZone: 'normal' } } }
      }
      if (url === '/thoughtdag/api/subagents/dispatch') {
        return { ok: true, status: 202, async json() { return { job: { id: 'sub-1', status: 'queued' }, stats: { maxActive: 8 } } } }
      }
      return { ok: true, status: 200, async json() { return { extensions: [] } } }
    },
  })

  await api.create({ workspaceId: 'ws-1', cwd: '/tmp/worktree-slice-1', agentPreset: 'standard' })
  assert.equal(sessionCreates[0].cwd, '/tmp/worktree-slice-1')
  assert.equal(sessionCreates[0].workspaceId, 'ws-1')

  const streamed = await api.streamEvents('sess-cwd-1', { since: 2 })
  assert.equal(streamed.ok, true)
  assert.equal(streamed.nextSeq, 3)

  const dispatched = await api.subagents.dispatch({ lane: 'foreground', prompt: 'run slice', cwd: '/tmp/worktree-slice-1' })
  assert.equal(dispatched.job.id, 'sub-1')

  assert.equal(bridge.researchMaterials.readWorkspaceText, undefined)
  assert.equal(bridge.researchMaterials.openWorkspacePath, undefined)
})

test('observer supports unlimited multi-turn ask_user_question answers and cancelQuestion on one session', async () => {
  const answered = []
  let cancelledCount = 0
  let currentInteraction = null
  const statusListeners = new Set()
  const sessionId = 'sess-multi-qa'
  const makeQuestionInteraction = (callId, questionText) => ({
    key: `question:${sessionId}:${callId}`,
    kind: 'question',
    sessionId,
    callId,
    questions: [{ id: `q-${callId}`, question: questionText, options: [{ label: 'A' }, { label: 'B' }] }],
    subscribe: () => () => {},
    getSnapshot: () => ({ closed: false, state: 'open', channel: 'waterfall' }),
    async answer(payload) { answered.push({ callId, payload }) },
    async cancel() { cancelledCount += 1 },
  })
  const bridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      retain: () => ({
        ready: Promise.resolve({
          session: { getSnapshot: () => ({ openState: 'ready', running: true, removed: false }), subscribe: () => () => {} },
          eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} },
        }),
        release() {},
      }),
    },
    uiSession: {
      sessionStatus: {
        getSnapshot: () => new Map([[sessionId, { pendingInteraction: currentInteraction }]]),
        subscribe: fn => { statusListeners.add(fn); return () => statusListeners.delete(fn) },
      },
    },
    layout: {},
  })

  const snapshots = []
  currentInteraction = makeQuestionInteraction('call-1', '第 1 轮问题？')
  const observer = await bridge.canvasExecution.observe(sessionId, s => snapshots.push(s))
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.answerQuestion(`question:${sessionId}:call-1`, 'call-1', [{ id: 'q-call-1', selected: ['A'] }])

  currentInteraction = makeQuestionInteraction('call-2', '第 2 轮问题？')
  for (const fn of statusListeners) fn()
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.answerQuestion(`question:${sessionId}:call-2`, 'call-2', [{ id: 'q-call-2', selected: ['B'] }])

  currentInteraction = makeQuestionInteraction('call-3', '第 3 轮问题？')
  for (const fn of statusListeners) fn()
  assert.equal(snapshots.at(-1).interaction.answerable, true)
  await observer.cancelQuestion(`question:${sessionId}:call-3`, 'call-3')

  assert.equal(answered.length, 2)
  assert.equal(cancelledCount, 1)
  observer.release()
})

test('listPresets localizes built-in presets, getModelCatalog forwards reasoning metadata, and selectPreset unlocks submit', async () => {
  const selectModelCalls = []
  const selectPresetCalls = []
  let allowSwitch = true
  const sessionId = 'session-effort-1'
  const remotePresets = {
    async list() {
      return {
        ok: true,
        value: {
          presets: [
            { id: 'standard', name: 'standard', description: '', isDefault: true },
            { id: 'ptc', name: '', description: '' },
            { id: 'minimal', name: 'minimal' },
            { id: 'cordis', name: 'cordis' },
            { id: 'scientific', name: '科研证据模式', description: '带证据校验的科研模式' },
            { id: 'broken-one', name: '坏掉的', broken: true },
          ],
        },
      }
    },
    async select(sid, presetId) {
      selectPresetCalls.push([sid, presetId])
      if (!allowSwitch) return { ok: false, error: { code: 'agent-preset/locked', message: 'This session has already started' } }
      return { ok: true, value: presetId }
    },
  }
  const remoteSession = {
    async modelCatalog() {
      return {
        ok: true,
        value: {
          groups: [
            {
              id: 'deepseek',
              name: 'DeepSeek',
              models: [{
                id: 'deepseek-reasoner',
                name: 'DeepSeek R1',
                description: 'Reasoning model',
                reasoning: {
                  efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'Deep think' }],
                  defaultEffort: 'high',
                },
              }],
            },
            {
              id: 'openai',
              name: 'OpenAI',
              models: [{ id: 'gpt-4o', name: 'GPT-4o', description: 'Fast chat model' }],
            },
          ],
          default: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
        },
      }
    },
    async selectModel(payload) {
      selectModelCalls.push(structuredClone(payload))
      return { ok: true }
    },
  }
  const session = {
    projections: { faceOf: () => ({ getSnapshot: () => 'standard' }) },
    getSnapshot: () => ({ openState: 'ready', running: false, removed: false }),
    subscribe: () => () => {},
    beginSubmission: () => ({ requestId: 'req-effort-1', abandon() {} }),
    prompt: async () => ({ ok: true }),
  }
  const bridge = createHostBridge({
    sessions: {
      list: { getSnapshot: () => ({ byId: { [sessionId]: { id: sessionId } } }) },
      create: () => sessionId,
      retain: () => ({ ready: Promise.resolve({ session, eventSource: { getSnapshot: () => ({ entries: [] }), subscribe: () => () => {} } }), release() {} }),
    },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    layout: {},
    getRemotePresets: () => remotePresets,
    getRemoteSession: () => remoteSession,
  })
  const api = bridge.canvasExecution

  const presets = await api.listPresets()
  assert.deepEqual(presets.map(p => [p.id, p.name]), [
    ['standard', '标准模式'],
    ['ptc', 'PTC 模式'],
    ['minimal', '极简模式'],
    ['cordis', '创造模式'],
    ['scientific', '科研证据模式'],
  ])
  assert.equal(presets[4].description, '带证据校验的科研模式')

  const catalog = await api.getModelCatalog()
  assert.deepEqual(catalog.default, { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' })
  assert.deepEqual(catalog.defaultSelection, catalog.default)
  assert.equal(catalog.models[0].id, 'deepseek::deepseek-reasoner')
  assert.deepEqual(catalog.models[0].efforts, ['low', 'high'])
  assert.equal(catalog.models[1].reasoning, undefined)
  assert.deepEqual(await api.listModels(), catalog.models)

  const observer = await api.observe(sessionId, () => {})
  await observer.submit('q1', async () => {}, undefined, [], { model: 'deepseek::deepseek-reasoner', reasoningEffort: 'low', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls.at(-1), { sessionId, provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'low' })

  await observer.submit('q2', async () => {}, undefined, [], { model: 'harness/agent/openai/gpt-4o', reasoningEffort: 'medium', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls.at(-1), { sessionId, provider: 'openai', model: 'gpt-4o', reasoningEffort: 'medium' })

  await observer.submit('q3', async () => {}, undefined, [], { model: 'harness/agent', reasoningEffort: 'low', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls.at(-1), { sessionId, provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'low' })

  await observer.submit('q4', async () => {}, undefined, [], { reasoningEffort: 'high', skipPresetCheck: true })
  assert.deepEqual(selectModelCalls.at(-1), { sessionId, provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' })

  const countBefore = selectModelCalls.length
  await observer.submit('q5', async () => {}, undefined, [], { model: 'harness/agent', skipPresetCheck: true })
  assert.equal(selectModelCalls.length, countBefore)

  // selectPreset contract
  await assert.rejects(() => observer.submit('hello', async () => {}, undefined, [], { agentPreset: 'neutral-lab-mode' }), /无法确认目标 Agent preset/)
  const switched = await api.selectPreset(sessionId, 'neutral-lab-mode')
  assert.deepEqual(switched, { ok: true, preset: 'neutral-lab-mode' })
  assert.deepEqual(selectPresetCalls, [[sessionId, 'neutral-lab-mode']])
  assert.equal((await observer.submit('hello', async () => {}, undefined, [], { agentPreset: 'neutral-lab-mode' })).accepted, true)

  allowSwitch = false
  assert.equal((await api.selectPreset(sessionId, 'other-mode')).ok, false)
  await assert.rejects(() => observer.submit('hello again', async () => {}, undefined, [], { agentPreset: 'other-mode' }), /无法确认目标 Agent preset/)
  observer.release()
})

test('researchMaterials workspace lifecycle & openWorkspacePreservingPanel keeps native-workbench active', async () => {
  const opened = []
  const createdCalls = []
  const listeners = new Set()
  let items = []
  let activePanelId = WORKBENCH_PANEL_ID
  const selectedPanels = []

  const bridge = createHostBridge({
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: {
      list: {
        getSnapshot: () => ({ phase: 'ready', state: 'ready', items }),
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
      },
      async create(payload) {
        createdCalls.push(payload)
        const ws = { workspaceId: 'ws-created', path: payload.path, title: 'default', sessionIds: [] }
        items = [ws]
        for (const fn of listeners) fn()
        return ws
      },
    },
    uiWorkspace: {
      pickDirectory: async () => '/tmp/phytory-picked',
      openWorkspace: async (id) => {
        opened.push(id)
        await Promise.resolve()
        activePanelId = null
        selectedPanels.push(null)
      },
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId }) },
      selectPanel: (id) => {
        selectedPanels.push(id)
        activePanelId = id
      },
    },
  })

  const rm = bridge.researchMaterials
  assert.deepEqual(rm.getWorkspacesState(), { phase: 'ready', items: [] })
  assert.equal(await rm.pickDirectory(), '/tmp/phytory-picked')
  let notified = 0
  const unsub = rm.subscribeWorkspaces(() => { notified += 1 })
  const created = await rm.createWorkspace({ path: '/tmp/phytory-default', title: 'default' })
  unsub()
  assert.equal(created.workspaceId, 'ws-created')
  assert.deepEqual(createdCalls, [{ path: '/tmp/phytory-default' }])
  assert.deepEqual(opened, ['ws-created'])
  assert.equal(notified, 1)
  assert.equal(activePanelId, WORKBENCH_PANEL_ID)
  assert.equal(selectedPanels.at(-1), WORKBENCH_PANEL_ID)
})

// ---------------------------------------------------------------------------
// 3. Hooks-capable virtual-tree React harness for Controller/Sidebar tests
// ---------------------------------------------------------------------------

function createTestReact(options = {}) {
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

function findAll(root, predicate, out = []) {
  if (!root || typeof root !== 'object' || !root.$$host) return out
  if (predicate(root)) out.push(root)
  for (const child of root.children ?? []) {
    if (child && typeof child === 'object' && child.$$host) findAll(child, predicate, out)
  }
  return out
}

function findOne(root, predicate) {
  return findAll(root, predicate)[0] ?? null
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.children ?? []).map(textOf).join('')
}

function hasClass(node, className) {
  return String(node?.props?.className ?? '').split(/\s+/).filter(Boolean).includes(className)
}

function isHiddenInTree(node) {
  let cursor = node
  while (cursor) {
    if (cursor.props?.hidden === true) return true
    cursor = cursor.parent
  }
  return false
}

// ---------------------------------------------------------------------------
// 4. ADR-0014 Model Connection controller + UI tests (direct imports)
// ---------------------------------------------------------------------------

test('ADR-0014 Model Connection: Layout A launcher, Magpie discovery/fallback/tuning preservation, disconnect, Desktop loopback OAuth, and onboarding', async t => {
  const flush = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  function setupModelConnectionHarness(options = {}) {
    const { React, mount } = createTestReact()
    const windowOpenCalls = []
    const mutatedSettings = []
    const credentialSets = []
    const credentialUnsets = []
    const discoverRequests = []
    const accountCalls = []
    const emittedChanges = []
    let settingsRevision = 1
    let defaultRevision = 1
    const providers = structuredClone(options.initialProviders ?? {})
    const creds = new Map(Object.entries(options.initialCredentials ?? {}))
    const discoverImpl = options.discoverImpl ?? (async () => ({
      ok: true,
      value: [
        { id: 'group/never-stuck', name: 'Never Stuck', contextWindow: 262144, maxTokens: 65536, inputModalities: ['text', 'image'] },
        { id: 'auto/glm-5.3', name: 'GLM 5.3' },
      ],
    }))
    let accountView = structuredClone(options.initialAccountView ?? {
      status: 'signed-out',
      links: { usageUrl: 'https://platform.deepseek.com', topUpUrl: 'https://platform.deepseek.com/top_up' },
      attempt: null,
    })
    let catalogGroups = structuredClone(options.initialCatalogGroups ?? [])

    const remoteSettings = {
      async describe() {
        return {
          ok: true,
          value: {
            writable: true,
            hasDocument: true,
            namespaces: [
              { ns: 'llm-pi-ai', value: { providers: structuredClone(providers) }, revision: settingsRevision },
              { ns: 'agent-default-model', value: { provider: 'deepseek-official', model: 'deepseek-flash' }, revision: defaultRevision },
            ],
          },
        }
      },
      async mutate(ns, ops, expectedRevision) {
        mutatedSettings.push({ ns, ops: structuredClone(ops), expectedRevision })
        if (ns === 'llm-pi-ai') {
          settingsRevision += 1
          for (const op of ops) {
            if (op.op === 'set' && op.path[0] === 'providers' && op.path[1]) {
              providers[op.path[1]] = structuredClone(op.value)
              catalogGroups = [{ id: op.path[1], name: op.value.displayName || op.path[1], models: op.value.models }]
            } else if (op.op === 'unset' && op.path[0] === 'providers' && op.path[1]) {
              delete providers[op.path[1]]
              catalogGroups = catalogGroups.filter(g => g.id !== op.path[1])
            }
          }
          return { ok: true, value: { ns, revision: settingsRevision } }
        }
        if (ns === 'agent-default-model') {
          defaultRevision += 1
          return { ok: true, value: { ns, revision: defaultRevision } }
        }
        return { ok: true, value: { ns, revision: 1 } }
      },
    }
    const remoteCredentials = {
      async describe(refs) {
        const out = {}
        for (const ref of refs) out[ref] = { configured: creds.has(ref), writable: true }
        return { ok: true, value: out }
      },
      async set(ref, value) {
        credentialSets.push({ ref, value })
        creds.set(ref, value)
        return { ok: true }
      },
      async unset(ref) {
        credentialUnsets.push(ref)
        creds.delete(ref)
        return { ok: true }
      },
    }
    const remoteLlm = {
      async discoverModels(ns, req) {
        discoverRequests.push({ ns, req: structuredClone(req) })
        return discoverImpl(ns, req)
      },
    }
    const remoteAccount = {
      async getState() { return { ok: true, value: structuredClone(accountView) } },
      async getProfile() { return { ok: true, value: { status: 'ready', value: { id: 'u1', name: 'Dr. Lin', contact: '138****0000' } } } },
      async startSignIn(clientMeta, callbackOrigin, loginSource) {
        accountCalls.push({ op: 'startSignIn', clientMeta, callbackOrigin, loginSource })
        accountView = {
          ...accountView,
          attempt: { id: 'att-1', phase: 'waiting-browser', authorizeUrl: 'https://platform.deepseek.com/dsh/authorize?state=abc' },
        }
        return { ok: true, value: structuredClone(accountView) }
      },
      async cancelSignIn(id) {
        accountCalls.push({ op: 'cancelSignIn', id })
        accountView = { ...accountView, attempt: { id, phase: 'cancelled' } }
        return { ok: true, value: structuredClone(accountView) }
      },
      async hasRunningAccountTasks() { return { ok: true, value: false } },
      async signOut() {
        accountCalls.push({ op: 'signOut' })
        accountView = { ...accountView, status: 'signed-out', attempt: null }
        return { ok: true, value: structuredClone(accountView) }
      },
    }

    const controller = createModelConnectionController({
      getRemoteSettings: () => remoteSettings,
      getRemoteCredentials: () => remoteCredentials,
      getRemoteLlm: () => remoteLlm,
      getRemoteAccount: () => remoteAccount,
      getRemoteSession: () => ({ initializeDefaultModel: async () => ({ ok: true }) }),
      getModelCatalog: async () => ({
        models: catalogGroups.flatMap(g => g.models.map(m => ({ id: `${g.id}::${m.id}` }))),
      }),
      getActiveLocale: () => 'zh-CN',
      getColorScheme: () => 'light',
      isDesktop: () => Boolean(options.desktop),
      resolveCallbackOrigin: () => resolveAccountCallbackOrigin({
        streamBaseUrl: options.streamBaseUrl ?? null,
        locationOrigin: options.location?.origin ?? 'http://127.0.0.1:3080',
      }),
      openExternalWindow: (url, target, features) => {
        windowOpenCalls.push({ url, target, features })
        return null
      },
      emitChanged: () => { emittedChanges.push(true) },
    })
    void controller.refresh()
    t.after(() => controller.dispose())

    const components = createModelConnectionComponents({
      React,
      controller,
      BrandMark: () => React.createElement('span', { 'data-phytory-mark': '' }),
      tWorkbench: k => k,
      env: {
        doc: { addEventListener() {}, removeEventListener() {} },
        getColorScheme: () => 'light',
        openExternalWindow: (url, target, features) => {
          windowOpenCalls.push({ url, target, features })
          return null
        },
      },
    })

    return {
      React, mount, controller, components, providers, creds,
      windowOpenCalls, mutatedSettings, credentialSets, credentialUnsets,
      discoverRequests, accountCalls, emittedChanges,
    }
  }

  // Scenario 1: Fresh Desktop -> Magpie connect + auto-default + write-only key + Desktop loopback OAuth
  const h1 = setupModelConnectionHarness({
    desktop: true,
    streamBaseUrl: 'http://127.0.0.1:45678',
    location: { protocol: 'phytory-app:', origin: 'phytory-app://app' },
  })
  const view = h1.mount(() => h1.React.createElement(h1.components.PhytoryModelConnectionLauncher, { wide: true, t: k => k }))
  await flush()

  const unconfiguredBtn = findOne(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'unconfigured')
  assert.ok(unconfiguredBtn, 'unconfigured state must render direct connect trigger')
  unconfiguredBtn.props.onClick()
  await flush()

  const dialog = findOne(view.tree(), n => 'data-phytory-model-connection-dialog' in n.props)
  assert.ok(dialog && dialog.props['data-phytory-mc-tab'] === 'magpie')

  findOne(view.tree(), n => 'data-phytory-mc-url' in n.props).props.onChange({ target: { value: 'http://127.0.0.1:3425/v1' } })
  findOne(view.tree(), n => 'data-phytory-mc-key' in n.props).props.onChange({ target: { value: 'sk-magpie-live-test' } })
  await flush()
  await findOne(view.tree(), n => n.tag === 'form').props.onSubmit({ preventDefault() {} })
  await flush(10)

  assert.equal(h1.discoverRequests.length, 1)
  assert.equal(h1.discoverRequests[0].req.baseURL, 'http://127.0.0.1:3425/v1')
  assert.deepEqual(h1.credentialSets, [{ ref: 'MAGPIE_API_KEY', value: 'sk-magpie-live-test' }])
  assert.equal(h1.providers.magpie.models.length, 2)
  const defaultMutation = h1.mutatedSettings.find(m => m.ns === 'agent-default-model')
  assert.ok(defaultMutation)
  assert.deepEqual(defaultMutation.ops[0], { op: 'set', path: ['provider'], value: 'magpie' })
  assert.deepEqual(defaultMutation.ops[1], { op: 'set', path: ['model'], value: 'group/never-stuck' })

  const connectedBtn = findOne(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'connected')
  connectedBtn.props.onClick()
  await flush()
  const menu = findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props)
  assert.ok(menu && !/contactUs|联系我们/i.test(textOf(menu)))

  findOne(view.tree(), n => 'data-phytory-mc-menu-deepseek' in n.props).props.onClick()
  await flush()
  findOne(view.tree(), n => 'data-phytory-mc-ds-start' in n.props).props.onClick()
  await flush(10)

  assert.equal(h1.accountCalls[0].op, 'startSignIn')
  assert.equal(h1.accountCalls[0].callbackOrigin, 'http://127.0.0.1:45678')
  assert.equal(h1.windowOpenCalls.length, 1)
  assert.ok(h1.windowOpenCalls[0].url.includes('theme=light'))

  findOne(view.tree(), n => 'data-phytory-mc-close' in n.props).props.onClick()
  await flush()
  assert.equal(h1.accountCalls.at(-1).op, 'cancelSignIn')
  assert.equal(h1.accountCalls.at(-1).id, 'att-1')

  // Scenario 2: Discovery failure auto-expands Advanced options + manual model fallback
  const h2 = setupModelConnectionHarness({
    discoverImpl: async () => ({ ok: false, error: { message: '401 Unauthorized' } }),
  })
  const view2 = h2.mount(() => h2.React.createElement(h2.components.PhytoryModelConnectionLauncher, { wide: true, t: k => k }))
  await flush()
  h2.controller.openModal({ tab: 'magpie' })
  await flush()
  findOne(view2.tree(), n => 'data-phytory-mc-url' in n.props).props.onChange({ target: { value: 'https://relay.example.com/v1' } })
  findOne(view2.tree(), n => 'data-phytory-mc-key' in n.props).props.onChange({ target: { value: 'sk-manual-key' } })
  await flush()
  await findOne(view2.tree(), n => n.tag === 'form').props.onSubmit({ preventDefault() {} })
  await flush(10)

  assert.ok(findOne(view2.tree(), n => 'data-phytory-mc-error' in n.props))
  assert.ok(findOne(view2.tree(), n => 'data-phytory-mc-adv-body' in n.props))
  findOne(view2.tree(), n => 'data-phytory-mc-manual-models' in n.props).props.onChange({ target: { value: 'custom/model-a, custom/model-b' } })
  await flush()
  await findOne(view2.tree(), n => n.tag === 'form').props.onSubmit({ preventDefault() {} })
  await flush(10)
  assert.deepEqual(h2.providers.magpie.models.map(m => m.id), ['custom/model-a', 'custom/model-b'])

  // Scenario 3: Existing Web-style Magpie preserves MAGPIE_GATEWAY_KEY, per-model tuning, onboarding auto-complete, and sibling shared key
  const h3 = setupModelConnectionHarness({
    initialProviders: {
      magpie: {
        displayName: 'Magpie',
        apiKeyEnv: 'MAGPIE_GATEWAY_KEY',
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:3425/v1',
        streamIdleTimeoutMs: 600000,
        models: [{ id: 'group/never-stuck', name: '永不卡住', reasoningEfforts: { high: 'high', xhigh: 'xhigh' } }],
      },
      'magpie-responses': {
        displayName: 'Magpie · Responses',
        apiKeyEnv: 'MAGPIE_GATEWAY_KEY',
        api: 'openai-responses',
        baseURL: 'http://127.0.0.1:3425/v1',
        models: [{ id: 'auto/gpt-6-luna' }],
      },
    },
    initialCredentials: { MAGPIE_GATEWAY_KEY: 'existing-secret' },
    initialCatalogGroups: [{ id: 'magpie', name: 'Magpie', models: [{ id: 'group/never-stuck' }] }],
  })
  let onboardingCompleted = 0
  const obView3 = h3.mount(() => h3.React.createElement(h3.components.PhytoryModelConnectionOnboarding, {
    explicit: false,
    complete: () => { onboardingCompleted += 1 },
    t: k => k,
  }))
  await flush(8)
  assert.equal(onboardingCompleted, 1)
  assert.equal(obView3.tree(), null)

  const view3 = h3.mount(() => h3.React.createElement(h3.components.PhytoryModelConnectionLauncher, { wide: true, t: k => k }))
  await flush()
  h3.controller.openModal({ tab: 'magpie' })
  await flush()
  await findOne(view3.tree(), n => n.tag === 'form').props.onSubmit({ preventDefault() {} })
  await flush(10)
  assert.equal(h3.credentialSets.length, 0)
  assert.equal(h3.providers.magpie.apiKeyEnv, 'MAGPIE_GATEWAY_KEY')
  assert.equal(h3.providers.magpie.streamIdleTimeoutMs, 600000)
  assert.deepEqual(h3.providers.magpie.models[0].reasoningEfforts, { high: 'high', xhigh: 'xhigh' })
  assert.equal(h3.providers.magpie.models[1].id, 'auto/glm-5.3')

  h3.controller.openModal({ tab: 'magpie' })
  await flush()
  findOne(view3.tree(), n => 'data-phytory-mc-disconnect' in n.props).props.onClick()
  await flush()
  await findOne(view3.tree(), n => 'data-phytory-mc-disconnect-proceed' in n.props).props.onClick()
  await flush(10)
  assert.equal(h3.providers.magpie, undefined)
  assert.equal(h3.credentialUnsets.length, 0)
})

test('Model Connection launcher uses FloatingPopover (unclipped right-end on 56px rail, top-start when wide), crisp key icon, and 宿主高级设置 copy', async t => {
  const flush = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
  let wideFlag = false
  const railAnchorBox = { left: 10, right: 46, top: 716, bottom: 752, width: 36, height: 36 }
  const wideAnchorBox = { left: 12, right: 268, top: 716, bottom: 752, width: 256, height: 36 }
  const { React, mount } = createTestReact({
    onHostNode(node) {
      if (node.props?.['data-phytory-mc-trigger'] === 'connected') {
        node.getBoundingClientRect = () => (wideFlag ? wideAnchorBox : railAnchorBox)
        node.contains = (target) => target === node
      }
    },
  })
  const docListeners = new Map()
  const winListeners = new Map()
  const portalTargets = []
  let activeTheme = 'precision-dark'
  const bodyEl = {
    appendChild() {},
    getAttribute: (k) => (k === 'data-phytory-theme' ? activeTheme : null),
    hasAttribute: (k) => k === 'data-ds-dark-theme' && activeTheme !== 'archival-light',
  }
  const mockDoc = {
    body: bodyEl,
    documentElement: { getAttribute: () => activeTheme, hasAttribute: () => false },
    addEventListener(type, fn) {
      const set = docListeners.get(type) ?? new Set()
      set.add(fn)
      docListeners.set(type, set)
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
  }
  const mockWin = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener(type, fn) {
      const set = winListeners.get(type) ?? new Set()
      set.add(fn)
      winListeners.set(type, set)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
  }
  const mockReactDOM = {
    createPortal(node, container) {
      portalTargets.push(container)
      return React.createElement('portal-root', { 'data-portal': 'body' }, node)
    },
  }

  const controller = createModelConnectionController({
    getRemoteSettings: () => ({
      async describe() {
        return {
          ok: true,
          value: {
            writable: true,
            namespaces: [{
              ns: 'llm-pi-ai',
              value: {
                providers: {
                  magpie: {
                    baseURL: 'http://127.0.0.1:3425/v1',
                    api: 'openai-completions',
                    apiKeyEnv: 'MAGPIE_API_KEY',
                    models: [{ id: 'group/never-stuck' }],
                  },
                },
              },
              revision: 1,
            }],
          },
        }
      },
    }),
    getRemoteCredentials: () => ({
      async describe() { return { ok: true, value: { MAGPIE_API_KEY: { configured: true, writable: true } } } },
    }),
    getModelCatalog: async () => ({ models: [{ id: 'magpie::group/never-stuck' }] }),
  })
  await controller.refresh()
  t.after(() => controller.dispose())

  const { FloatingPopover } = createFloatingPopover({
    React,
    ReactDOM: mockReactDOM,
    doc: mockDoc,
    win: mockWin,
  })
  const { PhytoryModelConnectionLauncher } = createModelConnectionComponents({
    React,
    controller,
    BrandMark: () => React.createElement('span', { 'data-phytory-mark': '' }),
    FloatingPopover,
    tWorkbench: (k) => WORKBENCH_LOCALE_DICTS.zh[k] ?? k,
    env: { doc: mockDoc, win: mockWin, getColorScheme: () => 'dark' },
  })

  // Collapsed 56px rail mode (wide=false)
  const view = mount(() => React.createElement(PhytoryModelConnectionLauncher, {
    wide: wideFlag,
    openSettings() {},
    t: (k) => WORKBENCH_LOCALE_DICTS.zh[k] ?? k,
  }))
  await flush()

  const railTrigger = findOne(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'connected')
  assert.ok(railTrigger)

  // Key SVG path on rail button must be crisp and valid (not the malformed legacy path)
  const railKeyPath = findOne(railTrigger, n => n.tag === 'path')
  assert.ok(railKeyPath && typeof railKeyPath.props.d === 'string')
  assert.equal(railKeyPath.props.d.includes('M15 7a4 4 0 1 1-7.75'), false, 'broken legacy key SVG path must be replaced')
  assert.match(railKeyPath.props.d, /a\d+(?:\.\d+)? \d+(?:\.\d+)? 0 1 0/, 'key SVG must have a clean circular bow')

  railTrigger.props.onClick()
  await flush()

  assert.ok(portalTargets.includes(bodyEl), 'Model Connection menu must portal to document.body outside clipping sidebar')
  const railMenu = findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props)
  assert.ok(railMenu)
  assert.equal(railMenu.props['data-placement'], 'right-end')
  assert.equal(railMenu.props['data-phytory-theme'], 'precision-dark')
  assert.equal(railMenu.props['data-ds-dark-theme'], '')
  assert.equal(parseInt(railMenu.props.style.left, 10) >= railAnchorBox.right, true, 'collapsed menu must open to the right of the 56px rail')

  // Host settings copy in zh and en
  assert.equal(WORKBENCH_LOCALE_DICTS.zh.mcMenuHostSettings, '宿主高级设置')
  assert.equal(WORKBENCH_LOCALE_DICTS.en.mcMenuHostSettings, 'Host settings')
  const hostSettingsBtn = findOne(railMenu, n => 'data-phytory-mc-menu-settings' in n.props)
  assert.equal(textOf(hostSettingsBtn), '宿主高级设置')

  // Menu key icon matches the redrawn crisp path
  const menuMagpieBtn = findOne(railMenu, n => 'data-phytory-mc-menu-magpie' in n.props)
  const menuKeyPath = findOne(menuMagpieBtn, n => n.tag === 'path')
  assert.equal(menuKeyPath.props.d, railKeyPath.props.d)

  // Escape closes menu and returns focus to trigger
  view.focusLog.length = 0
  for (const fn of docListeners.get('keydown') ?? []) {
    fn({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  }
  await flush()
  assert.equal(findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props), null)
  assert.ok(view.focusLog.some(el => el.props?.['data-phytory-mc-trigger'] === 'connected'))

  // Expanded footer mode (wide=true) opens upward (top-start) under command-dark
  activeTheme = 'command-dark'
  wideFlag = true
  view.rerender()
  await flush()
  const wideTrigger = findOne(view.tree(), n => n.props?.['data-phytory-mc-trigger'] === 'connected')
  wideTrigger.props.onClick()
  await flush()

  const wideMenu = findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props)
  assert.ok(wideMenu)
  assert.equal(wideMenu.props['data-placement'], 'top-start')
  assert.equal(wideMenu.props['data-phytory-theme'], 'command-dark')
  assert.equal(parseInt(wideMenu.props.style.top, 10) < wideAnchorBox.top, true)

  // Outside pointerdown closes
  for (const fn of docListeners.get('pointerdown') ?? []) fn({ target: { tag: 'main' } })
  await flush()
  assert.equal(findOne(view.tree(), n => 'data-phytory-mc-menu' in n.props), null)

  // CSS contract: .dsh-td-floating-popover defines 3-theme tokens and .dsh-td-mc-menu is not clipped by position: absolute
  assert.match(clientCssText, /\.dsh-td-floating-popover\s*\{[\s\S]*?position:\s*fixed/)
  assert.match(clientCssText, /\[data-phytory-theme="precision-dark"\]\.dsh-td-floating-popover/)
  assert.match(clientCssText, /\[data-phytory-theme="command-dark"\]\.dsh-td-floating-popover/)
  assert.equal(/\.dsh-td-mc-menu\s*\{[^}]*position:\s*absolute/i.test(clientCssText), false)

  view.unmount()
})

// ---------------------------------------------------------------------------
// 5. Sidebar Shell, Workspace/Session Tree, Presentation & Onboarding tests
// ---------------------------------------------------------------------------

async function mountSidebarDirect(t, options = {}) {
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
  const projectSource = options.source ?? 'project'
  const sessionSnapshot = options.sessions ?? { ids: [], byId: {} }
  const sessionAssociationsList = options.associations ?? []
  const pinnedSessionIds = [...(options.pinnedSessionIds ?? [])]
  const archivedSessionIds = [...(options.archivedSessionIds ?? [])]
  const domainPackHealth = {
    hasDegradedOrMissingDatasets: Boolean(options.domainPackHealth?.hasDegradedOrMissingDatasets),
    degradedCount: options.domainPackHealth?.degradedCount ?? 0,
    missingDatasetCount: options.domainPackHealth?.missingDatasetCount ?? 0,
  }
  const healthListeners = new Set()
  const notifyHealth = () => { for (const fn of healthListeners) fn() }
  const workbenchMode = {
    route: options.initialMode?.route ?? 'canvas',
    sessionId: options.initialMode?.sessionId ?? null,
    workspaceId: options.initialMode?.workspaceId ?? null,
    workspaceFilter: options.initialMode?.workspaceFilter ?? '',
    stagePresentation: options.initialMode?.stagePresentation ?? false,
    settingsCategory: options.initialMode?.settingsCategory ?? null,
    settingsSection: options.initialMode?.settingsSection ?? null,
    domainPackHealth,
  }
  const modeListeners = new Set()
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
    setWorkspaceFilter(wsId) {
      const normalized = typeof wsId === 'string' ? wsId.trim() : ''
      calls.push({ kind: 'setWorkspaceFilter', workspaceId: normalized })
      workbenchMode.workspaceFilter = normalized
      if (workbenchMode.route === 'session') workbenchMode.workspaceId = normalized || null
      notifyMode()
    },
    readWorkbenchMode() { return { ...workbenchMode, domainPackHealth: { ...domainPackHealth } } },
    subscribeWorkbenchMode(fn) { modeListeners.add(fn); return () => modeListeners.delete(fn) },
    readDomainPackHealth() { return { ...domainPackHealth } },
    subscribeDomainPackHealth(fn) { healthListeners.add(fn); return () => healthListeners.delete(fn) },
    openSettingsSection(section, category) {
      calls.push({ kind: 'openSettingsSection', section, category: category ?? null })
      if (options.openSettingsSectionResult === false) return false
      workbenchMode.route = 'aux'
      workbenchMode.settingsSection = section
      workbenchMode.settingsCategory = category ?? (section === 'desktop-domain-packs' ? 'packs' : 'general')
      notifyMode()
      return true
    },
    async snapshot() {
      const activeRow = projectRows.find(p => p.id === activeProjectId) ?? projectRows[0] ?? null
      return {
        activeId: activeRow?.id ?? null,
        activeName: activeRow?.name ?? null,
        source: projectSource,
        tutorialActive: options.tutorialActive === true,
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
      const boundWsId = hasExplicitWs ? (createOpts.workspaceId ?? null) : (workbenchMode.workspaceFilter || null)
      calls.push({ kind: 'createProject', id: nextId, name: nextName, options: createOpts ?? null, workspaceId: boundWsId })
      projectRows = [{ id: nextId, name: nextName, archived: false, workspaceId: boundWsId }, ...projectRows]
      activeProjectId = nextId
      workbenchMode.route = 'canvas'
      for (const fn of bridgeListeners) fn()
      notifyMode()
      return nextId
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
  const importWorkbench = () => {
    if (workbenchLoadMode === 'reject') return Promise.reject(workbenchError)
    if (workbenchLoadMode === 'deferred') {
      return new Promise((resolve, reject) => {
        resolveDeferredWorkbench = () => resolve({ BRAND: brand, sidebarBridge })
        rejectDeferredWorkbench = (err = workbenchError) => reject(err)
      })
    }
    return Promise.resolve({ BRAND: brand, sidebarBridge })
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
      list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: workspaceItems }), subscribe: () => () => {} },
      rename: async (id, title) => { calls.push({ kind: 'renameWorkspace', id, title }) },
      delete: async (id) => { calls.push({ kind: 'deleteWorkspace', id }) },
    },
    uiWorkspace: {
      openWorkspace: async (id) => { calls.push({ kind: 'openWorkspace', id }) },
      openSession: (id) => { calls.push({ kind: 'openHostSession', id }) },
      pickDirectory: async () => { calls.push({ kind: 'pickDirectory' }); return '/tmp/picked' },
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
    locale: {
      dicts: upstreamDicts,
      snapshot: { active: currentLocale },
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
  const win = {
    innerWidth: options.viewport?.width ?? 1440,
    innerHeight: options.viewport?.height ?? 800,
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

  const sidebarEntry = (slotEntries.get('sidebar') ?? [])[0]
  assert.ok(sidebarEntry, 'sidebar slot must be registered')

  const useSessions = (selector) => selector(sessionSnapshot)
  const useWorkspaces = (selector) => selector({ items: workspaceItems, archivedSessionIds, pinnedSessionIds })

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
    const extra = slotName === 'sidebar.workspaces' ? { useSessions, useWorkspaces } : {}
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
    setActivePanel(panelId) { activePanel = panelId; return mounted.rerender() },
    setCollapsed(next) { collapsed = next; return mounted.rerender() },
    setLocale(next) { currentLocale = next; for (const fn of localeListeners) fn(); return mounted.rerender() },
    setWorkspaces(next) { workspaceItems = next; return mounted.rerender() },
    setWorkbenchMode(patch) {
      if (patch && typeof patch === 'object' && patch.domainPackHealth) {
        Object.assign(domainPackHealth, patch.domainPackHealth)
      }
      Object.assign(workbenchMode, patch)
      notifyMode()
      return mounted.rerender()
    },
    setDomainPackHealth(patch) {
      Object.assign(domainPackHealth, patch)
      notifyHealth()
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

test('entry wires settings.onboarding welcome-notice, rebrands hero mark/title/upstream locale, and removes .dsh-td-sidebar-home', async t => {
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
  const welcomeSlot = (s.slotEntries.get('settings.onboarding') ?? []).find(e => e.options.id === 'welcome-notice')
  assert.ok(welcomeSlot && welcomeSlot.options.order === -100 && welcomeSlot.options.priority === -100)
  const dicts = s.localeDicts.get('dsh-thoughtdag-workbench')
  assert.ok(dicts?.zh?.welcomeTitle?.includes('禾络'))
  assert.equal(/DeepSeek Harness/i.test(dicts?.zh?.welcomeBody ?? ''), false)
  assert.equal(/DeepSeek Harness/i.test(dicts?.en?.welcomeBody ?? ''), false)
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
  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases')), /画布 \(1\)/)
  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'sessions')), /会话 \(1\)/)
  assert.match(textOf(findOne(s.tree(), n => 'data-td-unbound-canvases-toggle' in n.props)), /未绑定画布 \(1\)/)
  assert.equal(findOne(s.tree(), n => 'data-td-unbound-canvases-body' in n.props), null, 'unbound canvases subgroup starts collapsed')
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
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'open-in-host').props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'openHostSession' || c.kind === 'selectPanel'),
    [{ kind: 'openHostSession', id: 'sess-1' }, { kind: 'selectPanel', panelId: null }],
  )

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

test('top workspace switcher uses single FloatingPopover with top feedback banner, inline management, WorkspaceInitDialog CTA, collapsed rail, and controlled standalone WorkbenchWorkspaces', async t => {
  const now = Date.now()
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: ['s-1'] },
      { workspaceId: 'ws-2', title: '工作区二', path: '/tmp/ws-2', sessionIds: ['s-2'] },
    ],
    defaultWorkspaceId: 'ws-1',
    projects: [
      { id: 'c-1', name: '干旱画布', archived: false, workspaceId: 'ws-1' },
      { id: 'c-2', name: '对照画布', archived: false, workspaceId: 'ws-2' },
      { id: 'c-unbound', name: '通用草稿', archived: false, workspaceId: null },
    ],
    sessions: {
      ids: ['s-1', 's-2', 's-cwd'],
      byId: {
        's-1': { id: 's-1', title: '干旱指标分析', updatedAt: now - 1000, cwd: '/tmp/ws-1' },
        's-2': { id: 's-2', title: '对照实验记录', updatedAt: now - 2000, cwd: '/tmp/ws-2' },
        's-cwd': { id: 's-cwd', title: '按路径匹配会话', updatedAt: now - 3000, cwd: '/tmp/ws-2/subdir' },
      },
    },
    pinnedSessionIds: ['s-1'],
    createSession: async () => ({ sessionId: 's-new-1' }),
  })

  // Old 3-box bar and inline manage drawer must be gone
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-filter' in n.props), null, 'legacy <select> filter must be replaced by switcher trigger')
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-quick-add' in n.props), null, 'legacy quick-add button must be removed')
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-manage-toggle' in n.props), null, 'legacy inline manage button must be removed')
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-management' in n.props), null, 'legacy inline manage drawer must be removed')

  // Single full-width trigger displays active Workspace Scope + 默认 badge
  const trigger = findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props)
  assert.ok(trigger, 'single Workspace Switcher trigger must render')
  assert.equal(trigger.props['aria-expanded'], 'false')
  assert.match(textOf(trigger), /工作区一/)
  assert.ok(findOne(trigger, n => 'data-td-workspace-summary-default' in n.props))
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-1'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-2'), null)

  // Open floating switcher popover (portaled to document.body, no inline drawer)
  trigger.props.onClick()
  await s.flush()
  const popover = findOne(s.tree(), n => 'data-td-workspace-popover' in n.props)
  assert.ok(popover, 'clicking trigger must open FloatingPopover')
  assert.ok('data-td-floating-popover' in popover.props)
  assert.ok(s.portalTargets.includes(s.doc.body), 'Workspace Switcher popover must portal to document.body')
  assert.equal(popover.props['data-placement'], 'bottom-start')
  assert.ok(findOne(popover, n => n.props?.['data-td-workspace-option'] === ''), '全部工作区 row must render in popover')

  // Switch workspace to ws-2 via popover option (initial default ws-1 synced on startup first)
  findOne(popover, n => n.props?.['data-td-workspace'] === 'ws-2').props.onClick()
  await s.flush()
  assert.deepEqual(
    s.calls.filter(c => c.kind === 'setWorkspaceFilter'),
    [
      { kind: 'setWorkspaceFilter', workspaceId: 'ws-1' },
      { kind: 'setWorkspaceFilter', workspaceId: 'ws-2' },
    ],
  )
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-popover' in n.props), null, 'selecting workspace must close switcher popover')
  assert.match(textOf(findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props)), /工作区二/)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-session'] === 's-cwd'))

  findOne(s.tree(), n => 'data-td-session-add' in n.props).props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'createSession'))
  assert.ok(s.calls.some(c => c.kind === 'openSessionMode' && c.sessionId === 's-new-1'))

  // Reopen switcher, set default workspace, verify top status banner sits BEFORE scrollable list
  findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props).props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  const wsMenu = findOne(s.tree(), n => n.props?.['data-td-workspace-menu'] === 'ws-2')
  assert.ok(wsMenu && 'data-td-floating-popover' in wsMenu.props, 'workspace row ⋯ menu must use FloatingPopover')
  findOne(wsMenu, n => n.props?.['data-td-action'] === 'ws-set-default').props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'putOnboarding' && c.body.defaultWorkspaceId === 'ws-2'))
  assert.ok(s.calls.some(c => c.kind === 'windowEvent' && c.type === 'wb-default-workspace-changed' && c.detail?.defaultWorkspaceId === 'ws-2'))
  const openPopAfterDefault = findOne(s.tree(), n => 'data-td-workspace-popover' in n.props)
  const noteIdx = openPopAfterDefault.children.findIndex(c => c?.props && 'data-td-workspace-note' in c.props)
  const listIdx = openPopAfterDefault.children.findIndex(c => c?.props && 'data-td-workspace-list' in c.props)
  assert.ok(noteIdx >= 0 && listIdx > noteIdx, 'status/error banner must render ABOVE the scrollable workspace list')

  // Switching default workspace to null via event switches active scope back to 全部工作区
  s.dispatchWindowEvent('wb-default-workspace-changed', { defaultWorkspaceId: null })
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspaces' in n.props).props['data-td-workspace-filter-active'], '')
  assert.match(textOf(findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props)), /全部工作区/)

  // Rename workspace inside open switcher
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-rename').props.onClick()
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-rename' in n.props).props.onChange({ target: { value: '工作区二修订' } })
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-rename' in n.props).props.onKeyDown({ key: 'Enter', preventDefault() {} })
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'renameWorkspace'), [{ kind: 'renameWorkspace', id: 'ws-2', title: '工作区二修订' }])

  // Delete workspace confirmation
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-delete').props.onClick()
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-delete-confirm' in n.props).props.onClick()
  await s.flush()
  assert.deepEqual(s.calls.filter(c => c.kind === 'deleteWorkspace'), [{ kind: 'deleteWorkspace', id: 'ws-2' }])

  // Sticky bottom CTA "+ 建立或选择本地工作区" invokes sidebarBridge.openWorkspaceInitDialog() and NEVER calls pickDirectory()
  const createCta = findOne(s.tree(), n => 'data-td-workspace-create-cta' in n.props)
  assert.ok(createCta && textOf(createCta).includes('建立或选择本地工作区'))
  createCta.props.onClick()
  await s.flush()
  assert.equal(s.calls.filter(c => c.kind === 'openWorkspaceInitDialog').length, 1)
  assert.equal(s.calls.filter(c => c.kind === 'pickDirectory').length, 0, 'Web/Desktop switcher CTA must not call pickDirectory()')
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-popover' in n.props), null, 'opening WorkspaceInitDialog must close switcher popover')

  // Error path: failed set-default and unavailable openWorkspaceInitDialog show visible top banner inside popover
  const errS = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    workspaces: [{ workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: [] }],
    failOnboardingPutStatus: 403,
    disableWorkspaceInitDialog: true,
  })
  findOne(errS.tree(), n => 'data-td-workspace-switcher-trigger' in n.props).props.onClick()
  await errS.flush()
  findOne(errS.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-1').props.onClick()
  await errS.flush()
  findOne(errS.tree(), n => n.props?.['data-td-action'] === 'ws-set-default').props.onClick()
  await errS.flush()
  const errBanner = findOne(errS.tree(), n => 'data-td-workspace-note' in n.props)
  assert.ok(errBanner && errBanner.props.role === 'alert' && /403/.test(textOf(errBanner)))
  const errPop = findOne(errS.tree(), n => 'data-td-workspace-popover' in n.props)
  assert.ok(
    errPop.children.findIndex(c => c?.props && 'data-td-workspace-note' in c.props)
      < errPop.children.findIndex(c => c?.props && 'data-td-workspace-list' in c.props),
    'error banner must stay pinned above the scrollable list',
  )
  findOne(errS.tree(), n => 'data-td-workspace-create-cta' in n.props).props.onClick()
  await errS.flush()
  assert.equal(errS.calls.filter(c => c.kind === 'pickDirectory').length, 0)
  const unavailableBanner = findOne(errS.tree(), n => 'data-td-workspace-note' in n.props)
  assert.ok(unavailableBanner && unavailableBanner.props.role === 'alert' && /创建窗口/.test(textOf(unavailableBanner)))

  // Collapsed 56px rail removes old folder button and renders the 6 settled slots
  const rail = await mountSidebarDirect(t, {
    activePanel: 'host-chat',
    collapsed: true,
    includeSettingsSlot: true,
    workspaces: [{ workspaceId: 'ws-1', title: '主工作区', path: '/tmp/ws-1', sessionIds: ['s-1'] }],
    defaultWorkspaceId: 'ws-1',
    initialMode: { route: 'canvas', workspaceFilter: 'ws-1', workspaceId: 'ws-1' },
    createSession: async () => ({ sessionId: 's-rail-new-1' }),
  })
  assert.equal(findOne(rail.tree(), n => 'data-td-sidebar-workspaces-toggle' in n.props), null, 'old collapsed folder button must be removed')
  const visibleButtons = findAll(rail.tree(), n => n.tag === 'button' && !isHiddenInTree(n))
  assert.equal(visibleButtons.length, 6, 'collapsed 56px rail must render exactly 6 slots')
  assert.ok('data-td-sidebar-brand-home' in visibleButtons[0].props, 'slot 1: brand mark')
  assert.ok('data-td-sidebar-toggle' in visibleButtons[1].props, 'slot 2: expand sidebar')
  assert.ok('data-td-sidebar-rail-search' in visibleButtons[2].props, 'slot 3: search (⌘K)')
  assert.ok('data-td-sidebar-quick-new' in visibleButtons[3].props, 'slot 4: mode-aware quick new')
  assert.ok('data-td-sidebar-rail-tools' in visibleButtons[4].props, 'slot 5: tools & management')
  assert.ok('data-phytory-mc-trigger' in visibleButtons[5].props, 'slot 6: model connection')

  // Slot 2 expand toggle shows right-pointing arrow when collapsed and left-pointing arrow when expanded
  const collapsedTogglePath = findOne(visibleButtons[1], n => n.tag === 'path')
  assert.equal(collapsedTogglePath.props.d, 'M9 4v16M4 4h16v16H4zM13 9l3 3-3 3')

  // Slot 4 quick new in Canvas Mode creates a canvas
  assert.equal(visibleButtons[3].props['data-td-quick-new-mode'], 'canvas')
  assert.equal(visibleButtons[3].props['aria-label'], '新建画布')
  visibleButtons[3].props.onClick()
  await rail.flush()
  assert.ok(rail.calls.some(c => c.kind === 'createProject'), 'quick new in Canvas Mode must create canvas')
  assert.equal(rail.activePanel, WORKBENCH_PANEL_ID)

  // Slot 4 quick new in Session Mode creates a session scoped to active workspace
  rail.calls.length = 0
  rail.setWorkbenchMode({ route: 'session', workspaceFilter: 'ws-1', workspaceId: 'ws-1' })
  await rail.flush()
  const quickNewSession = findOne(rail.tree(), n => 'data-td-sidebar-quick-new' in n.props)
  assert.equal(quickNewSession.props['data-td-quick-new-mode'], 'session')
  assert.equal(quickNewSession.props['aria-label'], '新会话')
  quickNewSession.props.onClick()
  await rail.flush()
  assert.ok(rail.calls.some(c => c.kind === 'createSession' && c.input?.workspaceId === 'ws-1' && c.input?.cwd === '/tmp/ws-1'))
  assert.ok(rail.calls.some(c => c.kind === 'openSessionMode' && c.sessionId === 's-rail-new-1' && c.options?.workspaceId === 'ws-1'))

  // Slot 3 search expands sidebar and focuses #td-sidebar-search
  rail.focusLog.length = 0
  findOne(rail.tree(), n => 'data-td-sidebar-rail-search' in n.props).props.onClick()
  await rail.flush()
  assert.equal(rail.collapsed, false)
  assert.ok(rail.focusLog.some(el => el.props?.id === 'td-sidebar-search'), 'rail search must expand sidebar and focus #td-sidebar-search')

  // Expanded toggle flips back to left-pointing collapse arrow
  const expandedTogglePath = findOne(findOne(rail.tree(), n => 'data-td-sidebar-toggle' in n.props), n => n.tag === 'path')
  assert.equal(expandedTogglePath.props.d, 'M9 4v16M4 4h16v16H4zM16 9l-3 3 3 3')

  // Slot 5 tools expands sidebar and opens 工具与管理
  rail.setCollapsed(true)
  await rail.flush()
  findOne(rail.tree(), n => 'data-td-sidebar-rail-tools' in n.props).props.onClick()
  await rail.flush()
  assert.equal(rail.collapsed, false)
  assert.equal(findOne(rail.tree(), n => 'data-td-tools' in n.props).props.open, true)

  // Brand mark renders dark-theme SVG companion switched via precision-dark / command-dark CSS
  const darkMarkSvg = findOne(rail.tree(), n => n.tag === 'svg' && 'data-phytory-mark-dark' in n.props)
  assert.ok(darkMarkSvg, 'BrandMark must provide dark-theme SVG mark for precision-dark and command-dark')
  assert.match(clientCssText, /\[data-phytory-theme="precision-dark"\] \.dsh-td-brand-mark-dark/)
  assert.match(clientCssText, /\[data-phytory-theme="command-dark"\] \.dsh-td-brand-mark-dark/)
  assert.match(clientCssText, /\[data-phytory-theme="precision-dark"\] \.dsh-td-brand-mark-light/)
  assert.match(clientCssText, /\[data-phytory-theme="command-dark"\] \.dsh-td-brand-mark-light/)

  // Controlled standalone WorkbenchWorkspaces
  const observed = []
  const controlled = await mountSidebarDirect(t, {
    mount: 'workspaces',
    workspaces: [{ workspaceId: 'ws-ctrl', title: '受控工作区', sessionIds: [] }],
    defaultWorkspaceId: 'ws-ctrl',
    workspacesProps: {
      workspaceManagementOpen: false,
      onWorkspaceManagementOpenChange: (next) => observed.push(next),
    },
  })
  const treeBefore = controlled.tree()
  findOne(treeBefore, n => 'data-td-workspace-switcher-trigger' in n.props).props.onClick()
  await controlled.flush()
  assert.deepEqual(observed, [true])
  assert.equal(controlled.tree(), treeBefore)
})

test('CanvasSidebar collapses on Presentation Mode (Session + Extension Panel #F7), handles canvas rename (#F8), and sidebar search (#F12/#F13)', async t => {
  const expanded = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialMode: { route: 'session', workspaceId: 'ws-1', stagePresentation: false },
    projects: [
      { id: 'proj-1', name: '初始画布', archived: false },
      { id: 'proj-2', name: '对照画布', archived: false },
    ],
  })

  // Presentation Mode enter/exit without focus steal
  expanded.setWorkbenchMode({ stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true)
  assert.equal(expanded.focusLog.length, 0)
  expanded.setWorkbenchMode({ stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false)

  // Extension Panel presentation mode (#F7)
  expanded.setWorkbenchMode({ route: 'atlas-viewer', stagePresentation: true })
  await expanded.flush()
  assert.equal(expanded.collapsed, true)
  expanded.setWorkbenchMode({ route: 'canvas', stagePresentation: false })
  await expanded.flush()
  assert.equal(expanded.collapsed, false)

  // Pre-collapsed sidebar stays collapsed with zero toggleSidebar calls
  const preCollapsed = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: true,
    initialMode: { route: 'session', workspaceId: 'ws-1', stagePresentation: false },
    source: 'corpus',
  })
  const togglesBefore = preCollapsed.calls.filter(c => c.kind === 'toggleSidebar').length
  preCollapsed.setWorkbenchMode({ stagePresentation: true })
  await preCollapsed.flush()
  preCollapsed.setWorkbenchMode({ stagePresentation: false })
  await preCollapsed.flush()
  assert.equal(preCollapsed.calls.filter(c => c.kind === 'toggleSidebar').length, togglesBefore)

  // #F8: + 新建画布 lands directly without opening rename form; manual rename closes on Escape / outside pointerdown / nav
  findOne(expanded.tree(), n => 'data-td-canvas-add' in n.props).props.onClick()
  await expanded.flush()
  assert.equal(findOne(expanded.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  const openManualRename = async (canvasId) => {
    findOne(expanded.tree(), n => n.props?.['data-td-canvas-more'] === canvasId).props.onClick()
    await expanded.flush()
    findOne(expanded.tree(), n => n.props?.['data-td-action'] === 'canvas-rename').props.onClick()
    await expanded.flush()
    assert.ok(findOne(expanded.tree(), n => n.props?.['data-td-canvas-rename-form'] === canvasId))
  }
  await openManualRename('proj-1')
  expanded.dispatchDocumentEvent('keydown', { key: 'Escape', isComposing: false, preventDefault() {} })
  await expanded.flush()
  assert.equal(findOne(expanded.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  await openManualRename('proj-1')
  expanded.dispatchDocumentEvent('pointerdown', { target: { closest: () => null } })
  await expanded.flush()
  assert.equal(findOne(expanded.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  await openManualRename('proj-1')
  expanded.setActiveProject('proj-2')
  await expanded.flush()
  assert.equal(findOne(expanded.tree(), n => 'data-td-canvas-rename-form' in (n?.props ?? {})), null)

  // #F12/#F13: #td-sidebar-search, wb-focus-sidebar-search, and zero synthetic data-td-corpus row
  const searchInput = findOne(preCollapsed.tree(), n => 'data-td-workspaces-search' in (n?.props ?? {}))
  assert.equal(searchInput.props.id, 'td-sidebar-search')
  assert.equal(findOne(preCollapsed.tree(), n => 'data-td-corpus' in (n?.props ?? {})), null, 'synthetic 默认画布 corpus row must be removed')
  preCollapsed.dispatchWindowEvent('wb-focus-sidebar-search')
  await preCollapsed.flush()
  assert.equal(preCollapsed.collapsed, false)
})

test('unbound canvases collapse under concrete Workspace Scope, + 新建画布 inherits workspace, and 0-canvas empty state removes synthetic 默认画布/教程导览 row', async t => {
  // 1. Concrete Workspace Scope separates unbound canvases into default-collapsed disclosure & inherits workspace on create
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

  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases')), /画布 \(1\)/)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-bound'))
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-other'), null)
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-project'] === 'c-draft'), null, 'unbound canvas must stay hidden while disclosure is collapsed')

  const unboundToggle = findOne(s.tree(), n => 'data-td-unbound-canvases-toggle' in n.props)
  assert.ok(unboundToggle)
  assert.equal(unboundToggle.props['aria-expanded'], 'false')
  assert.match(textOf(unboundToggle), /未绑定画布 \(1\)/)
  assert.equal(findOne(s.tree(), n => 'data-td-unbound-canvases-body' in n.props), null)

  // Expanding disclosure reveals unbound canvases
  unboundToggle.props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-unbound-canvases-toggle' in n.props).props['aria-expanded'], 'true')
  const unboundBody = findOne(s.tree(), n => 'data-td-unbound-canvases-body' in n.props)
  assert.ok(unboundBody && findOne(unboundBody, n => n.props?.['data-td-project'] === 'c-draft'))

  // Collapse again, then search matching the unbound canvas -> auto-expands without false empty state
  findOne(s.tree(), n => 'data-td-unbound-canvases-toggle' in n.props).props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-unbound-canvases-body' in n.props), null)
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '草稿探索' } })
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-canvases-empty' in n.props), null, 'matching unbound canvas must not trigger no-match empty state')
  const autoExpanded = findOne(s.tree(), n => 'data-td-unbound-canvases-body' in n.props)
  assert.ok(autoExpanded && findOne(autoExpanded, n => n.props?.['data-td-project'] === 'c-draft'))

  // Clear search and click + 新建画布 under ws-1 -> passes { workspaceId: 'ws-1' } and lands in bound list
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '' } })
  await s.flush()
  findOne(s.tree(), n => 'data-td-canvas-add' in n.props).props.onClick()
  await s.flush()
  const createCall = s.calls.find(c => c.kind === 'createProject')
  assert.ok(createCall && createCall.options?.workspaceId === 'ws-1', '+ 新建画布 under concrete scope must pass active workspaceId')
  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases')), /画布 \(2\)/)
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === createCall.id))

  // Switching to 全部工作区 flattens all canvases with subtle 未绑定 tag and hides subgroup
  findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props).props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-workspace-option'] === '').props.onClick()
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-unbound-canvases-toggle' in n.props), null)
  assert.match(textOf(findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases')), /画布 \(4\)/)
  assert.equal(textOf(findOne(s.tree(), n => n.props?.['data-td-canvas-unbound'] === 'c-draft')), '未绑定')

  // 2. 0-canvas empty state (corpus & guided tutorial): zero synthetic data-td-corpus row + clear clickable CTA
  for (const tutorialActive of [false, true]) {
    const emptyS = await mountSidebarDirect(t, {
      activePanel: WORKBENCH_PANEL_ID,
      collapsed: false,
      locale: 'zh',
      source: 'corpus',
      tutorialActive,
      projects: [],
    })
    assert.equal(findOne(emptyS.tree(), n => 'data-td-corpus' in n.props), null, `data-td-corpus must not render when tutorialActive=${tutorialActive}`)
    assert.match(textOf(findOne(emptyS.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases')), /画布 \(0\)/)
    const emptyCta = findOne(emptyS.tree(), n => 'data-td-canvases-empty-add' in n.props)
    assert.ok(emptyCta, '0-canvas empty state must render interactive CTA button')
    assert.equal(hasClass(emptyCta, 'dsh-td-ws-empty-cta'), true, 'empty-state CTA must use dedicated outlined/tinted button class')
    assert.match(textOf(emptyCta), /新建.*画布/)
    emptyCta.props.onClick()
    await emptyS.flush()
    assert.equal(emptyS.calls.filter(c => c.kind === 'createProject').length, 1)
  }
})

test('floating row ⋯ menus flip upward near viewport bottom and all 3 boundary confirmations use native <dialog>.showModal() with glossary-clean copy', async t => {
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

  // 4. Remove workspace confirmation uses native <dialog>.showModal(), glossary copy, and outside backdrop press+release cancels
  findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props).props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-1').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-delete').props.onClick()
  await s.flush()
  const wsDialog = findOne(s.tree(), n => n.props?.['data-td-workspace-delete-dialog'] === 'ws-1')
  assert.ok(wsDialog && wsDialog.tag === 'dialog', 'remove workspace confirmation must be a native <dialog>')
  assert.equal(wsDialog.open, true)
  const wsDialogText = textOf(wsDialog)
  assert.match(wsDialogText, /不会删除本地目录、文件或历史会话/)
  assert.equal(/本地证据投影|\bdsh\b|registry/i.test(wsDialogText), false)
  assert.equal(findOne(wsDialog, n => 'data-td-workspace-delete-cancel' in n.props).props.autoFocus, true)

  // English localization check for remove workspace modal
  s.setLocale('en')
  const wsDialogEn = findOne(s.tree(), n => n.props?.['data-td-workspace-delete-dialog'] === 'ws-1')
  const wsDialogTextEn = textOf(wsDialogEn)
  assert.match(wsDialogTextEn, /Remove workspace\?/)
  assert.match(wsDialogTextEn, /Local folders, files, and session history are preserved/)
  assert.equal(textOf(findOne(wsDialogEn, n => 'data-td-workspace-delete-cancel' in n.props)), 'Cancel')
  assert.equal(textOf(findOne(wsDialogEn, n => 'data-td-workspace-delete-confirm' in n.props)), 'Remove workspace')
  assert.equal(/本地证据投影|\bdsh\b|registry/i.test(wsDialogTextEn), false)
  s.setLocale('zh')

  // Backdrop click (press + release outside dialog box) dismisses cleanly
  const wsDialogCurrent = findOne(s.tree(), n => n.props?.['data-td-workspace-delete-dialog'] === 'ws-1')
  wsDialogCurrent.props.onPointerDown?.({ target: wsDialogCurrent, clientX: 16, clientY: 16 })
  wsDialogCurrent.props.onPointerUp?.({ target: wsDialogCurrent, clientX: 16, clientY: 16 })
  await s.flush()
  assert.equal(findOne(s.tree(), n => n.props?.['data-td-workspace-delete-dialog'] === 'ws-1'), null)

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

  // 1. Canvas row omits persistent lock icon while keeping lock metadata in tooltip and canvas ⋯ menu
  const lockedItem = findOne(s.tree(), n => n.props?.['data-td-canvas-item'] === 'cv-locked')
  assert.ok(lockedItem && lockedItem.props['data-td-canvas-locked'] === 'true')
  assert.equal(findOne(s.tree(), n => 'data-td-canvas-lock-indicator' in n.props), null, 'canvas row must not render persistent lock icon')
  const lockedBtn = findOne(lockedItem, n => n.props?.['data-td-project'] === 'cv-locked')
  assert.match(lockedBtn.props.title, /已锁定自动命名/)
  findOne(lockedItem, n => n.props?.['data-td-canvas-more'] === 'cv-locked').props.onClick()
  await s.flush()
  const lockedMenu = findOne(s.tree(), n => n.props?.['data-td-canvas-menu'] === 'cv-locked')
  assert.ok(findOne(lockedMenu, n => n.props?.['data-td-canvas-lock-status'] === 'cv-locked'), 'canvas menu must retain lock status header')
  assert.ok(findOne(lockedMenu, n => n.props?.['data-td-action'] === 'canvas-unlock-title'))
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

test('persisted section collapse, 6-canvas fold, 40-session incremental pagination, and 3.5s auto-dismissing feedback toasts (T4 F8)', async t => {
  const now = Date.now()
  const manyProjects = Array.from({ length: 9 }, (_, i) => ({
    id: `cv-${i + 1}`,
    name: `实验画布-${i + 1}`,
    archived: false,
    workspaceId: 'ws-1',
  }))
  const sessionIds = Array.from({ length: 95 }, (_, i) => `sess-${i + 1}`)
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

  // 1. Canvas 6-item fold shows first 6, expands to all 9, folds back, keeps active canvas beyond index 5 visible
  const initialCanvases = findAll(s.tree(), n => 'data-td-project' in n.props)
  assert.equal(initialCanvases.length, 6, 'more than 6 canvases must fold to first 6 by default')
  const foldToggle = findOne(s.tree(), n => 'data-td-canvases-expand-toggle' in n.props)
  assert.ok(foldToggle && foldToggle.props['aria-expanded'] === 'false')
  assert.match(textOf(foldToggle), /展开全部 \(9\)/)

  foldToggle.props.onClick()
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-project' in n.props).length, 9)
  assert.equal(findOne(s.tree(), n => 'data-td-canvases-expand-toggle' in n.props).props['aria-expanded'], 'true')
  assert.equal(textOf(findOne(s.tree(), n => 'data-td-canvases-expand-toggle' in n.props)), '收起')

  // Collapse fold again, then activate cv-8 (index 7) -> cv-8 must stay visible even while folded
  findOne(s.tree(), n => 'data-td-canvases-expand-toggle' in n.props).props.onClick()
  await s.flush()
  s.setActiveProject('cv-8')
  await s.flush()
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'cv-8'), 'active canvas beyond index 5 must remain visible when folded')

  // Search reveals cv-9 directly without fold toggle
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '实验画布-9' } })
  await s.flush()
  assert.ok(findOne(s.tree(), n => n.props?.['data-td-project'] === 'cv-9'))
  assert.equal(findOne(s.tree(), n => 'data-td-canvases-expand-toggle' in n.props), null)
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '' } })
  await s.flush()

  // 2. Session incremental pagination loads batches of 40 and resets on filter change
  assert.equal(findAll(s.tree(), n => 'data-td-session' in n.props).length, 40)
  assert.equal(textOf(s.tree()).includes('用搜索缩小范围'), false, 'static dead-end truncation note must be replaced')
  const loadMore1 = findOne(s.tree(), n => 'data-td-sessions-load-more' in n.props)
  assert.ok(loadMore1 && textOf(loadMore1) === '显示更多（剩余 55 条）')

  loadMore1.props.onClick()
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-session' in n.props).length, 80)
  const loadMore2 = findOne(s.tree(), n => 'data-td-sessions-load-more' in n.props)
  assert.ok(loadMore2 && textOf(loadMore2) === '显示更多（剩余 15 条）')

  loadMore2.props.onClick()
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-session' in n.props).length, 95)
  assert.equal(findOne(s.tree(), n => 'data-td-sessions-load-more' in n.props), null)

  // Filter change resets batch count back to 40
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '分析会话' } })
  await s.flush()
  assert.equal(findAll(s.tree(), n => 'data-td-session' in n.props).length, 40)
  findOne(s.tree(), n => 'data-td-workspaces-search' in n.props).props.onChange({ target: { value: '' } })
  await s.flush()

  // 3. Auto-dismissing 3.5s toasts for rowNote (pin), canvasNote, and wsNote ok; errors remain persistent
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

  // wsNote success auto-dismisses at 3.5s
  findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props).props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-2').props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-action'] === 'ws-set-default').props.onClick()
  await s.flush()
  assert.ok(findOne(s.tree(), n => 'data-td-workspace-note' in n.props))
  await s.advanceTimers(3600)
  assert.equal(findOne(s.tree(), n => 'data-td-workspace-note' in n.props), null, 'wsNote success banner must auto-dismiss at 3.5s')

  // wsNote error stays persistent past 10s
  const errWs = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    workspaces: [{ workspaceId: 'ws-1', title: '工作区一', path: '/tmp/ws-1', sessionIds: [] }],
    failOnboardingPutStatus: 403,
  })
  findOne(errWs.tree(), n => 'data-td-workspace-switcher-trigger' in n.props).props.onClick()
  await errWs.flush()
  findOne(errWs.tree(), n => n.props?.['data-td-workspace-more'] === 'ws-1').props.onClick()
  await errWs.flush()
  findOne(errWs.tree(), n => n.props?.['data-td-action'] === 'ws-set-default').props.onClick()
  await errWs.flush()
  await errWs.advanceTimers(10000)
  assert.ok(findOne(errWs.tree(), n => 'data-td-workspace-note' in n.props && n.props.role === 'alert'), 'error banners must remain persistent')

  // 4. Persisted section collapse state survives remount & handles corrupt storage gracefully
  findOne(s.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases').props.onClick()
  await s.flush()
  const rawStored = s.storage.get('thoughtdag.sidebar.sections.v1')
  assert.ok(rawStored, 'section toggle must persist to thoughtdag.sidebar.sections.v1')
  assert.deepEqual(JSON.parse(rawStored), { canvasesOpen: false, sessionsOpen: true })

  const remounted = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialStorage: { 'thoughtdag.sidebar.sections.v1': rawStored },
  })
  assert.equal(findOne(remounted.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases').props['aria-expanded'], 'false')
  assert.equal(findOne(remounted.tree(), n => n.props?.['data-td-section-body'] === 'canvases').props.hidden, true)
  assert.equal(findOne(remounted.tree(), n => n.props?.['data-td-section-toggle'] === 'sessions').props['aria-expanded'], 'true')

  const corrupt = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: false,
    initialStorage: { 'thoughtdag.sidebar.sections.v1': '{invalid-json' },
  })
  assert.equal(findOne(corrupt.tree(), n => n.props?.['data-td-section-toggle'] === 'canvases').props['aria-expanded'], 'true')
  assert.equal(findOne(corrupt.tree(), n => n.props?.['data-td-section-toggle'] === 'sessions').props['aria-expanded'], 'true')
})

test('bottom Tools & Management Domain Packs entry, reactive health dot, and mutually exclusive active highlight (T4 F9)', async t => {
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
    domainPackHealth: { hasDegradedOrMissingDatasets: false, degradedCount: 0, missingDatasetCount: 0 },
  })

  const assertExclusiveCurrent = (predicate, label) => {
    const allCurrent = findAll(s.tree(), n => n.props?.['aria-current'] !== undefined && !('data-td-workspace-option' in n.props))
    assert.equal(allCurrent.length, 1, `expected exactly one active nav item for ${label}, got ${allCurrent.length}`)
    assert.ok(predicate(allCurrent[0]), `active nav item mismatch for ${label}`)
    const activeRows = findAll(s.tree(), n => hasClass(n, 'dsh-td-ws-row') && hasClass(n, 'is-active') && !('data-td-workspace-option' in n.props))
    const expectsRow = 'data-td-project' in allCurrent[0].props || 'data-td-session' in allCurrent[0].props
    assert.equal(activeRows.length, expectsRow ? 1 : 0, `expected ${expectsRow ? 1 : 0} active list rows for ${label}`)
  }

  // 1. Domain Packs button sits inside <details data-td-tools> alongside host panels, with localized copy
  const tools = findOne(s.tree(), n => 'data-td-tools' in n.props)
  const domainPacksBtn = findOne(tools, n => 'data-td-tools-domain-packs' in n.props)
  assert.ok(domainPacksBtn, '工具与管理 must include Domain Packs entry')
  assert.match(textOf(domainPacksBtn), /领域包/)
  assert.equal(findOne(domainPacksBtn, n => 'data-td-domain-packs-alert' in n.props), null, 'healthy packs must not show alert dot')

  s.setLocale('en')
  assert.match(textOf(findOne(s.tree(), n => 'data-td-tools-domain-packs' in n.props)), /Domain Packs/)
  s.setLocale('zh')

  // 2. Canvas mode: ONLY cv-1 is active; brand button never gets aria-current
  assertExclusiveCurrent(n => n.props?.['data-td-project'] === 'cv-1', 'canvas mode')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props).props['aria-current'], undefined)

  // 3. Reactive Domain Pack health indicator appears when degraded or missing datasets
  s.setDomainPackHealth({ hasDegradedOrMissingDatasets: true, degradedCount: 1, missingDatasetCount: 2 })
  await s.flush()
  const alertDot = findOne(s.tree(), n => 'data-td-domain-packs-alert' in n.props)
  assert.ok(alertDot, 'degraded/missing Domain Pack health must render status alert dot')
  assert.match(alertDot.props['aria-label'] ?? '', /异常|降级|数据集/)
  assert.ok(alertDot.props.title, 'status dot should include descriptive tooltip')

  // 4. Switching to host 插件 clears canvas/session active highlights and shows single return bar without duplicate brand button
  findOne(s.tree(), n => n.props?.['data-td-host-panel'] === 'host-plugins').props.onClick()
  await s.flush()
  assertExclusiveCurrent(n => n.props?.['data-td-host-panel'] === 'host-plugins', 'host plugins panel')
  assert.ok(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), 'single return bar must appear in host panel')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-brand-home' in n.props), null, 'expanded host panel must not duplicate brand return button')

  // 5. Clicking 领域包 returns to native-workbench and opens desktop-domain-packs with exclusive active highlight
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-tools-domain-packs' in n.props).props.onClick()
  await s.flush()
  assert.ok(s.calls.some(c => c.kind === 'selectPanel' && c.panelId === WORKBENCH_PANEL_ID))
  assert.ok(s.calls.some(c => c.kind === 'openSettingsSection' && c.section === 'desktop-domain-packs'))
  assertExclusiveCurrent(n => 'data-td-tools-domain-packs' in n.props, 'domain packs settings section')
  assert.equal(findOne(s.tree(), n => 'data-td-sidebar-return' in n.props), null)

  // 6. Session mode highlights ONLY active session; switching to host 自动化任务 immediately clears session active state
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

  // 1. All 5 section/subgroup/archived toggles use unified SVG chevron inside .dsh-td-ws-section-chevron with zero raw ▸/▾ glyphs
  const togglePredicates = [
    ['canvases', n => n.props?.['data-td-section-toggle'] === 'canvases'],
    ['unbound', n => 'data-td-unbound-canvases-toggle' in n.props],
    ['archived-canvases', n => 'data-td-canvas-archived-toggle' in n.props],
    ['sessions', n => n.props?.['data-td-section-toggle'] === 'sessions'],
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

test('startup default-workspace sync eliminates split-brain and + 新会话 under explicit 全部工作区 stays unbound', async t => {
  const s = await mountSidebarDirect(t, {
    activePanel: WORKBENCH_PANEL_ID,
    collapsed: true,
    locale: 'zh',
    workspaces: [
      { workspaceId: 'ws-default', title: '默认研究区', path: '/Users/dev/ws-default', sessionIds: [] },
      { workspaceId: 'ws-alt', title: '备选研究区', path: '/Users/dev/ws-alt', sessionIds: [] },
    ],
    defaultWorkspaceId: 'ws-default',
    initialMode: { route: 'canvas', workspaceFilter: '', workspaceId: null },
    createSession: async () => ({ sessionId: 's-unbound-1' }),
  })

  // 1. On startup with defaultWorkspaceId='ws-default', sidebar syncs 'ws-default' to workbench bridge
  assert.ok(
    s.calls.some(c => c.kind === 'setWorkspaceFilter' && c.workspaceId === 'ws-default'),
    'initial default workspace must sync to workbench bridge on startup',
  )
  // Collapsed rail Quick New in Canvas Mode immediately respects active default workspace on startup
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-quick-new' in n.props).props.onClick()
  await s.flush()
  assert.ok(
    s.calls.some(c => c.kind === 'createProject' && c.options?.workspaceId === 'ws-default'),
    'collapsed Quick New must inherit synced default workspace immediately on startup',
  )

  // Because initial sync does not mark userSelectedWorkspaceFilter, default-change events still follow
  s.calls.length = 0
  s.dispatchWindowEvent('wb-default-workspace-changed', { defaultWorkspaceId: 'ws-alt' })
  await s.flush()
  assert.equal(findOne(s.tree(), n => 'data-td-workspaces' in n.props).props['data-td-workspace-filter-active'], 'ws-alt')
  assert.ok(s.calls.some(c => c.kind === 'setWorkspaceFilter' && c.workspaceId === 'ws-alt'))

  // 2. Explicitly selecting 全部工作区 and clicking + 新会话 must NOT fall back to defaultWorkspace
  s.setCollapsed(false)
  await s.flush()
  findOne(s.tree(), n => 'data-td-workspace-switcher-trigger' in n.props).props.onClick()
  await s.flush()
  findOne(s.tree(), n => n.props?.['data-td-workspace-option'] === '').props.onClick()
  await s.flush()
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-session-add' in n.props).props.onClick()
  await s.flush()
  const createCall = s.calls.find(c => c.kind === 'createSession')
  assert.ok(createCall, '+ 新会话 must invoke sessions.create')
  assert.equal(createCall.input?.workspaceId, undefined, '+ 新会话 under 全部工作区 must not inject defaultWorkspaceId')
  assert.equal(createCall.input?.cwd, undefined, '+ 新会话 under 全部工作区 must not inject defaultWorkspace cwd')
  const openCall = s.calls.find(c => c.kind === 'openSessionMode')
  assert.ok(openCall && openCall.options?.workspaceId === null, '+ 新会话 under 全部工作区 must open Session Mode explicitly unbound')

  // 3. Collapsed rail Quick New in Session Mode under 全部工作区 also stays unbound
  s.setCollapsed(true)
  await s.flush()
  s.calls.length = 0
  findOne(s.tree(), n => 'data-td-sidebar-quick-new' in n.props).props.onClick()
  await s.flush()
  const railCreateCall = s.calls.find(c => c.kind === 'createSession')
  assert.ok(railCreateCall)
  assert.equal(railCreateCall.input?.workspaceId, undefined)
  const railOpenCall = s.calls.find(c => c.kind === 'openSessionMode')
  assert.ok(railOpenCall && railOpenCall.options?.workspaceId === null)
})

// ---------------------------------------------------------------------------
// 6. Direct Host Shell Stylesheet token & parity checks (client-src/client.css)
// ---------------------------------------------------------------------------

test('extracted client-src/client.css enforces 3-theme Botanical token parity, zero stray sidebar hexes, and motion allowlist', () => {
  const parseCssRules = (cssText) => {
    const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = []

    const parseBlock = (src) => {
      let i = 0
      const len = src.length
      while (i < len) {
        while (i < len && /\s/.test(src[i])) i += 1
        if (i >= len) break
        const headerStart = i
        while (i < len && src[i] !== '{' && src[i] !== '}') i += 1
        if (i >= len || src[i] === '}') {
          i += 1
          continue
        }
        const header = src.slice(headerStart, i).trim()
        i += 1
        const bodyStart = i
        let depth = 1
        let quote = null
        while (i < len && depth > 0) {
          const ch = src[i]
          if (quote) {
            if (ch === '\\') i += 1
            else if (ch === quote) quote = null
          } else if (ch === '"' || ch === "'") {
            quote = ch
          } else if (ch === '{') {
            depth += 1
          } else if (ch === '}') {
            depth -= 1
          }
          i += 1
        }
        const body = src.slice(bodyStart, i - 1)
        if (!header) continue
        if (header.startsWith('@')) {
          if (/^@(?:media|supports|layer)\b/i.test(header)) {
            parseBlock(body)
          }
          continue
        }
        const selectors = header
          .split(',')
          .map((sel) => sel.trim().replace(/\s+/g, ' '))
          .filter(Boolean)
        rules.push({ selector: header, selectors, body })
      }
    }

    parseBlock(cleaned)
    return rules
  }

  const sameSelectorList = (rule, expected) =>
    rule.selectors.length === expected.length
    && expected.every((sel, idx) => rule.selectors[idx] === sel)

  const parseVars = (block) => {
    const map = new Map()
    for (const m of block.matchAll(/(--td-[a-z0-9-]+)\s*:\s*([^;]+)/gi)) {
      map.set(m[1], m[2].trim().toLowerCase())
    }
    return map
  }

  const allRules = parseCssRules(clientCssText)
  assert.ok(allRules.length > 40, 'stylesheet should parse into selector rule blocks')

  const isSidebarSelector = (sel) =>
    /\.dsh-td-(?:sidebar|ws|canvas-rename|association-source|chevron)\b/.test(sel)
  const isThemeRootRule = (rule) =>
    rule.selectors.every((sel) => /^(?:html|body)\[data-phytory-theme="[^"]+"\]$/.test(sel))

  const sidebarAndThemeRules = allRules.filter(
    (rule) => isThemeRootRule(rule) || rule.selectors.some(isSidebarSelector),
  )
  assert.ok(sidebarAndThemeRules.length > 20)

  for (const rule of sidebarAndThemeRules) {
    assert.equal(
      /#6b5ce7|#eeebf2|#efedf5|#66616d|#6f6878|#8b8494|#f1eee8|#e5e1da|#b42318/i.test(rule.body),
      false,
      `sidebar rule "${rule.selector}" must contain zero residual purple-tinted or legacy upstream hex values`,
    )
  }

  const lightTokenBlocks = allRules.filter((rule) =>
    sameSelectorList(rule, ['.dsh-td-sidebar', '.dsh-td-ws', '.dsh-td-floating-popover']),
  )
  assert.equal(lightTokenBlocks.length, 1, 'light --td-* tokens must be shared across sidebar, ws, and floating popover')
  const darkTokenBlocks = allRules.filter((rule) =>
    sameSelectorList(rule, [
      '[data-ds-dark-theme] .dsh-td-sidebar',
      '[data-ds-dark-theme] .dsh-td-ws',
      '[data-ds-dark-theme].dsh-td-floating-popover',
      '[data-ds-dark-theme] .dsh-td-floating-popover',
    ]),
  )
  assert.equal(darkTokenBlocks.length, 1, 'generic dark --td-* tokens must be shared across sidebar, ws, and floating popover')

  const parseHexLuminance = (hex) => {
    const clean = hex.replace('#', '')
    const [r, g, b] = [0, 2, 4].map((i) => {
      const c = parseInt(clean.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const contrastRatio = (fg, bg) => {
    const l1 = parseHexLuminance(fg)
    const l2 = parseHexLuminance(bg)
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  }

  const lightVars = parseVars(lightTokenBlocks[0].body)
  const darkVars = parseVars(darkTokenBlocks[0].body)
  assert.equal(lightVars.get('--td-surface'), '#faf9f6')
  assert.equal(lightVars.get('--td-accent'), '#1f5e4b')
  assert.equal(lightVars.get('--td-on-danger'), '#ffffff')
  assert.equal(darkVars.get('--td-on-danger'), '#081016')
  assert.ok(contrastRatio(lightVars.get('--td-on-danger'), lightVars.get('--td-danger-bg')) >= 4.5)
  assert.ok(contrastRatio(lightVars.get('--td-on-danger'), lightVars.get('--td-danger')) >= 4.5)
  assert.ok(contrastRatio(darkVars.get('--td-on-danger'), darkVars.get('--td-danger-bg')) >= 4.5)
  assert.ok(contrastRatio(darkVars.get('--td-on-danger'), darkVars.get('--td-danger')) >= 4.5)
  assert.deepEqual([...lightVars.keys()].filter((name) => !darkVars.has(name)), [])

  const tokenRules = new Set([lightTokenBlocks[0], darkTokenBlocks[0]])
  const expectedOnDanger = { 'precision-dark': '#081016', 'command-dark': '#050c17' }
  for (const themeId of ['precision-dark', 'command-dark']) {
    const matches = allRules.filter((rule) =>
      sameSelectorList(rule, [
        `[data-phytory-theme="${themeId}"] .dsh-td-sidebar`,
        `[data-phytory-theme="${themeId}"] .dsh-td-ws`,
        `[data-phytory-theme="${themeId}"].dsh-td-floating-popover`,
        `[data-phytory-theme="${themeId}"] .dsh-td-floating-popover`,
      ]),
    )
    assert.equal(matches.length, 1, `sidebar stylesheet must declare shared Phytory theme tokens for ${themeId}`)
    tokenRules.add(matches[0])
    const themeVars = parseVars(matches[0].body)
    assert.equal(themeVars.get('--td-on-danger'), expectedOnDanger[themeId], `${themeId} --td-on-danger must match .stitch/DESIGN.md --color-on-status`)
    assert.ok(contrastRatio(themeVars.get('--td-on-danger'), themeVars.get('--td-danger-bg')) >= 4.5, `${themeId} danger rest contrast must be >= 4.5:1`)
    assert.ok(contrastRatio(themeVars.get('--td-on-danger'), themeVars.get('--td-danger')) >= 4.5, `${themeId} danger hover contrast must be >= 4.5:1`)
    assert.deepEqual([...lightVars.keys()].filter((name) => !themeVars.has(name)), [])
  }

  // Ensure .dsh-td-floating-popover does not duplicate --td-* token blocks outside the 4 shared theme blocks
  const duplicatePopoverTokenBlocks = allRules.filter((rule) =>
    !tokenRules.has(rule)
    && rule.selectors.some((sel) => sel.includes('.dsh-td-floating-popover'))
    && /--td-[a-z0-9-]+\s*:/i.test(rule.body),
  )
  assert.deepEqual(duplicatePopoverTokenBlocks.map((r) => r.selector), [], 'floating popover must not duplicate --td-* token blocks')

  // Confirm button must use valid longhand font declarations instead of illegal `font: 500 13px/1 inherit`
  const confirmBtnRule = allRules.find((rule) => sameSelectorList(rule, ['.dsh-td-confirm-btn']))
  assert.ok(confirmBtnRule, '.dsh-td-confirm-btn rule must exist')
  assert.equal(/\bfont\s*:\s*[^;]*\binherit\b/i.test(confirmBtnRule.body), false, '.dsh-td-confirm-btn must not use illegal font shorthand with inherit')
  assert.match(confirmBtnRule.body, /font-family\s*:\s*inherit/i)
  assert.match(confirmBtnRule.body, /font-size\s*:\s*13px/i)
  assert.match(confirmBtnRule.body, /font-weight\s*:\s*500/i)
  assert.match(confirmBtnRule.body, /line-height\s*:\s*1\b/i)

  const sidebarComponentRules = sidebarAndThemeRules.filter(
    (rule) => !tokenRules.has(rule) && !isThemeRootRule(rule),
  )
  assert.ok(sidebarComponentRules.length > 15)
  for (const rule of sidebarComponentRules) {
    assert.deepEqual(
      rule.body.match(/#[0-9a-f]{3,8}\b/gi) ?? [],
      [],
      `sidebar component rule "${rule.selector}" must use --td-* tokens instead of raw hex literals`,
    )
  }

  const allowedTransitionProps = new Set(['transform', 'opacity', 'background-color', 'border-color', 'none'])
  let transitionDeclCount = 0
  for (const rule of allRules) {
    for (const [, rawValue] of rule.body.matchAll(/transition\s*:\s*([^;}]+)/gi)) {
      transitionDeclCount += 1
      const cleaned = rawValue.replace(/\([^)]*\)/g, '')
      for (const clause of cleaned.split(',')) {
        const prop = clause.trim().split(/\s+/)[0]?.replace(/!important$/i, '').toLowerCase()
        if (prop) assert.ok(allowedTransitionProps.has(prop), `disallowed transition property: ${prop}`)
      }
    }
  }
  assert.ok(transitionDeclCount > 0)
})

// ---------------------------------------------------------------------------
// 7. Single compiled-bundle smoke test + deterministic freshness verification
// ---------------------------------------------------------------------------

test('compiled workbench/dsh/client.js matches client-src deterministically and registers dsh-thoughtdag cleanly', async t => {
  const [buildA, buildB] = await Promise.all([compileDshClientBundle(), compileDshClientBundle()])
  assert.equal(buildA.sha256, buildB.sha256, 'esbuild output must be byte-for-byte deterministic across runs')
  assert.equal(buildA.code, buildB.code)

  const freshness = await checkDshClientBundle()
  assert.equal(freshness.ok, true, `workbench/dsh/client.js drifted (${freshness.reason}); run npm --prefix workbench run build:client`)

  // Negative freshness check: drifted checked-in client.js must fail closed
  const driftRoot = await mkdtemp(join(tmpdir(), 'phytory-dsh-client-drift-'))
  t.after(() => rm(driftRoot, { recursive: true, force: true }))
  await cp(fileURLToPath(new URL('./client-src', import.meta.url)), join(driftRoot, 'dsh', 'client-src'), { recursive: true })
  await writeFile(join(driftRoot, 'dsh', 'client.js'), '// stale bundle\n', 'utf8')
  const drifted = await checkDshClientBundle({ workbenchDir: driftRoot })
  assert.equal(drifted.ok, false)
  assert.equal(drifted.reason, 'drifted')

  const registrations = []
  const styles = new Map()
  const cleanups = []
  const sandboxWindow = {
    __ModuleLoader__: {
      load(spec) {
        registrations.push(spec)
      },
    },
    setTimeout() { return 1 },
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
  }
  const sandboxDoc = {
    title: 'DeepSeek Harness',
    head: {
      querySelector(sel) {
        const m = /^style\[data-plugin-css="([^"]+)"\]$/.exec(sel)
        return m ? (styles.get(m[1]) ?? null) : null
      },
      querySelectorAll() { return [] },
      append(el) {
        const id = el.attrs?.['data-plugin-css']
        if (id) styles.set(id, el)
      },
    },
    createElement(tag) {
      return {
        tag,
        attrs: {},
        textContent: '',
        setAttribute(k, v) { this.attrs[k] = String(v) },
        getAttribute(k) { return this.attrs[k] ?? null },
      }
    },
  }
  const sandbox = {
    window: sandboxWindow,
    document: sandboxDoc,
    localStorage: { getItem: () => null, setItem() {} },
    location: { search: '?tdPanel=off', protocol: 'http:', origin: 'http://127.0.0.1:3080' },
    URLSearchParams,
    URL,
    AbortSignal,
    AbortController,
    performance: { now: () => 0 },
    console: { warn() {}, info() {}, error() {} },
    fetch: async () => ({ ok: true, status: 200, async json() { return { extensions: [] } } }),
    setTimeout: sandboxWindow.setTimeout,
    clearTimeout: sandboxWindow.clearTimeout,
  }
  sandbox.globalThis = sandbox

  const sandboxKeys = Object.keys(sandbox)
  const runCompiledBundle = new Function(...sandboxKeys, compiledBundleSource)
  runCompiledBundle(...sandboxKeys.map((key) => sandbox[key]))

  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].id, 'dsh-thoughtdag')
  const requiredModules = []
  const plugin = registrations[0].factory((name) => {
    requiredModules.push(name)
    if (name === 'react') return { createElement() {} }
    if (name === 'react-dom') return { createPortal(node) { return node } }
    assert.fail(`unexpected module require: ${name}`)
  })
  assert.deepEqual(requiredModules, ['react', 'react-dom'])
  assert.deepEqual([...plugin.inject], [...DSH_THOUGHTDAG_INJECT])

  const registeredSlots = []
  plugin.apply({
    sessions: { list: { getSnapshot: () => ({ byId: {} }) } },
    uiSession: { sessionStatus: { getSnapshot: () => new Map(), subscribe: () => () => {} } },
    workspaces: { list: { getSnapshot: () => ({ phase: 'ready', state: 'ready', items: [] }) } },
    uiWorkspace: {},
    slots: {
      inject(_name, fn) { cleanups.push(fn()) },
      register(opts) { registeredSlots.push(opts.name); return () => {} },
    },
    layout: {},
    locale: { register: () => () => {}, bind: () => k => k },
    remote: { session: {} },
    effect(fn) { cleanups.push(fn()) },
  })
  assert.ok(styles.has(HOST_SHELL_CSS_ID), 'compiled bundle must inject extracted client.css')
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes('dialog.dsh-td-mc-dialog'))
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes('.dsh-td-floating-popover'))
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes('.dsh-td-brand-mark-dark'))
  assert.ok(styles.get(HOST_SHELL_CSS_ID).textContent.includes(PHYTORY_THEME_KEY) === false)
  assert.equal(sandboxDoc.title, 'Phytory 禾络')
  assert.ok(registeredSlots.includes('main'))
  assert.ok(registeredSlots.includes('sidebar'))
  assert.ok(registeredSlots.includes('sidebar.workspaces'))
  assert.ok(registeredSlots.includes('settings.launcher'))
  assert.ok(registeredSlots.includes('settings.onboarding'))
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.canvasExecution?.observe, 'function')
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.researchMaterials?.listWorkspaces, 'function')
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.openModelConnection, 'function')
  assert.equal(typeof sandboxWindow.__dshThoughtDagHost?.getModelConnectionSummary, 'function')

  for (const cleanup of cleanups.reverse()) cleanup?.()
  assert.equal(sandboxDoc.title, 'DeepSeek Harness')
})
