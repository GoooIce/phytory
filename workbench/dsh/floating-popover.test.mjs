import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_POPOVER_MARGIN,
  DEFAULT_POPOVER_OFFSET,
  computeFloatingPopoverPosition,
  createFloatingPopover,
  readHostThemeAttributes,
} from './client-src/floating-popover.mjs'
import { createTestReact, findOne } from './client-test-helpers.mjs'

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
