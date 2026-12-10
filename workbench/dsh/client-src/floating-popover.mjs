/**
 * Shared viewport-aware floating popover primitive for the Phytory outer host shell.
 *
 * Mounts menus and popovers outside clipping sidebar containers (`.pI_x6G_sidebarCol`)
 * via `ReactDOM.createPortal(..., document.body)` (and promotes them to the browser
 * Top Layer via `popover="manual"` when natively supported), computes collision-aware
 * coordinates with automatic flip/clamping, inherits active Phytory theme attributes,
 * and handles outside pointerdown, Escape focus restoration, Tab dismissal, scroll/resize
 * repositioning, and ARIA menu arrow-key navigation.
 */

export const DEFAULT_POPOVER_OFFSET = 6
export const DEFAULT_POPOVER_MARGIN = 8

const VALID_SIDES = new Set(['top', 'bottom', 'left', 'right'])
const VALID_ALIGNS = new Set(['start', 'end'])

function clamp(value, min, max) {
  if (max < min) return min
  if (value < min) return min
  if (value > max) return max
  return value
}

function parsePlacement(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  const [rawSide, rawAlign] = text.split('-')
  const side = VALID_SIDES.has(rawSide) ? rawSide : 'bottom'
  const align = VALID_ALIGNS.has(rawAlign) ? rawAlign : 'start'
  return { side, align }
}

function normalizeRect(rect) {
  const left = Number.isFinite(rect?.left) ? rect.left : 0
  const top = Number.isFinite(rect?.top) ? rect.top : 0
  const width = Number.isFinite(rect?.width)
    ? rect.width
    : (Number.isFinite(rect?.right) ? Math.max(0, rect.right - left) : 0)
  const height = Number.isFinite(rect?.height)
    ? rect.height
    : (Number.isFinite(rect?.bottom) ? Math.max(0, rect.bottom - top) : 0)
  const right = Number.isFinite(rect?.right) ? rect.right : left + width
  const bottom = Number.isFinite(rect?.bottom) ? rect.bottom : top + height
  return { left, top, right, bottom, width, height }
}

/**
 * Pure geometry solver for viewport-aware floating popovers.
 *
 * Supports `bottom-start`, `bottom-end`, `top-start`, `top-end`,
 * `right-start`, `right-end`, `left-start`, and `left-end` with automatic
 * primary-axis flip on overflow and viewport clamping on both axes.
 */
export function computeFloatingPopoverPosition({
  anchorRect,
  menuSize,
  viewport,
  placement = 'bottom-start',
  offset = DEFAULT_POPOVER_OFFSET,
  margin = DEFAULT_POPOVER_MARGIN,
} = {}) {
  const anchor = normalizeRect(anchorRect)
  const menuW = Number.isFinite(menuSize?.width) && menuSize.width > 0 ? menuSize.width : 224
  const menuH = Number.isFinite(menuSize?.height) && menuSize.height > 0 ? menuSize.height : 160
  const vw = Number.isFinite(viewport?.width) && viewport.width > 0 ? viewport.width : 1280
  const vh = Number.isFinite(viewport?.height) && viewport.height > 0 ? viewport.height : 800
  const gap = Number.isFinite(offset) ? offset : DEFAULT_POPOVER_OFFSET
  const pad = Number.isFinite(margin) ? margin : DEFAULT_POPOVER_MARGIN

  const parsed = parsePlacement(placement)
  let side = parsed.side
  const align = parsed.align
  let flipped = false

  if (side === 'bottom') {
    const bottomSpace = vh - pad - anchor.bottom - gap
    const topSpace = anchor.top - pad - gap
    if (bottomSpace < menuH && (topSpace >= menuH || topSpace > bottomSpace)) {
      side = 'top'
      flipped = true
    }
  } else if (side === 'top') {
    const topSpace = anchor.top - pad - gap
    const bottomSpace = vh - pad - anchor.bottom - gap
    if (topSpace < menuH && (bottomSpace >= menuH || bottomSpace > topSpace)) {
      side = 'bottom'
      flipped = true
    }
  } else if (side === 'right') {
    const rightSpace = vw - pad - anchor.right - gap
    const leftSpace = anchor.left - pad - gap
    if (rightSpace < menuW && (leftSpace >= menuW || leftSpace > rightSpace)) {
      side = 'left'
      flipped = true
    }
  } else if (side === 'left') {
    const leftSpace = anchor.left - pad - gap
    const rightSpace = vw - pad - anchor.right - gap
    if (leftSpace < menuW && (rightSpace >= menuW || rightSpace > leftSpace)) {
      side = 'right'
      flipped = true
    }
  }

  let rawLeft = pad
  let rawTop = pad

  if (side === 'bottom' || side === 'top') {
    rawTop = side === 'bottom' ? anchor.bottom + gap : anchor.top - gap - menuH
    rawLeft = align === 'end' ? anchor.right - menuW : anchor.left
  } else {
    rawLeft = side === 'right' ? anchor.right + gap : anchor.left - gap - menuW
    rawTop = align === 'end' ? anchor.bottom - menuH : anchor.top
  }

  const maxWidth = Math.max(120, Math.floor(vw - pad * 2))
  const maxHeight = Math.max(120, Math.floor(vh - pad * 2))
  const effectiveW = Math.min(menuW, maxWidth)
  const effectiveH = Math.min(menuH, maxHeight)

  const left = Math.round(clamp(rawLeft, pad, vw - pad - effectiveW))
  const top = Math.round(clamp(rawTop, pad, vh - pad - effectiveH))

  return {
    top,
    left,
    placement: `${side}-${align}`,
    flipped,
    maxWidth,
    maxHeight,
  }
}

export function readHostThemeAttributes(doc) {
  const rawBody = doc?.body?.getAttribute?.('data-phytory-theme')
  const rawHtml = doc?.documentElement?.getAttribute?.('data-phytory-theme')
  const raw = rawBody || rawHtml || 'archival-light'
  const theme = raw === 'precision-dark' || raw === 'command-dark' || raw === 'archival-light'
    ? raw
    : 'archival-light'
  const hasDarkAttr = Boolean(
    doc?.body?.hasAttribute?.('data-ds-dark-theme')
    || doc?.documentElement?.hasAttribute?.('data-ds-dark-theme'),
  )
  return {
    theme,
    isDark: theme !== 'archival-light' || hasDarkAttr,
  }
}

export function supportsNativePopover(globalObj = globalThis) {
  try {
    const ctor = globalObj?.HTMLElement
    return typeof ctor === 'function' && Object.prototype.hasOwnProperty.call(ctor.prototype, 'popover')
  } catch {
    return false
  }
}

function elementContains(container, target) {
  if (!container || !target) return false
  if (container === target) return true
  if (typeof container.contains === 'function') {
    try { return Boolean(container.contains(target)) } catch { return false }
  }
  return false
}

export function createFloatingPopover({
  React,
  ReactDOM = null,
  doc = null,
  win = null,
  requestAnimationFrameFn = null,
} = {}) {
  const h = React.createElement
  const useIsoLayoutEffect = React.useLayoutEffect ?? React.useEffect
  const nativePopoverSupported = supportsNativePopover(win ?? globalThis)
  const activeStack = []

  const readViewport = () => ({
    width: (typeof win?.innerWidth === 'number' && win.innerWidth > 0)
      ? win.innerWidth
      : ((typeof doc?.documentElement?.clientWidth === 'number' && doc.documentElement.clientWidth > 0)
        ? doc.documentElement.clientWidth
        : 1280),
    height: (typeof win?.innerHeight === 'number' && win.innerHeight > 0)
      ? win.innerHeight
      : ((typeof doc?.documentElement?.clientHeight === 'number' && doc.documentElement.clientHeight > 0)
        ? doc.documentElement.clientHeight
        : 800),
  })

  const FloatingPopover = ({
    open,
    anchorRef,
    onClose,
    placement = 'bottom-start',
    offset = DEFAULT_POPOVER_OFFSET,
    margin = DEFAULT_POPOVER_MARGIN,
    matchAnchorWidth = false,
    minWidth = null,
    estimatedWidth = 224,
    estimatedHeight = 160,
    scrollBehavior = 'reposition',
    closeOnTab = undefined,
    role = undefined,
    className = '',
    ariaLabel = undefined,
    ariaLabelledBy = undefined,
    portalContainer = undefined,
    style = undefined,
    children,
    ...rest
  }) => {
    const popoverRef = React.useRef(null)
    const onCloseRef = React.useRef(onClose)
    onCloseRef.current = onClose

    const measureAndCompute = () => {
      const anchorEl = anchorRef?.current ?? null
      const anchorRect = typeof anchorEl?.getBoundingClientRect === 'function'
        ? anchorEl.getBoundingClientRect()
        : null
      if (!anchorRect) return null

      const popEl = popoverRef.current
      const popRect = typeof popEl?.getBoundingClientRect === 'function'
        ? popEl.getBoundingClientRect()
        : null
      const resolvedMinWidth = Math.max(
        Number.isFinite(minWidth) ? minWidth : 0,
        matchAnchorWidth && Number.isFinite(anchorRect.width) ? Math.round(anchorRect.width) : 0,
      )
      const measuredW = popRect && popRect.width > 0
        ? popRect.width
        : (typeof popEl?.offsetWidth === 'number' && popEl.offsetWidth > 0
          ? popEl.offsetWidth
          : Math.max(estimatedWidth, resolvedMinWidth))
      const measuredH = popRect && popRect.height > 0
        ? popRect.height
        : (typeof popEl?.offsetHeight === 'number' && popEl.offsetHeight > 0
          ? popEl.offsetHeight
          : estimatedHeight)

      const pos = computeFloatingPopoverPosition({
        anchorRect,
        menuSize: { width: measuredW, height: measuredH },
        viewport: readViewport(),
        placement,
        offset,
        margin,
      })
      return { ...pos, anchorWidth: Math.round(anchorRect.width || 0), minWidth: resolvedMinWidth }
    }

    const [position, setPosition] = React.useState(null)
    const [themeAttrs, setThemeAttrs] = React.useState(() => readHostThemeAttributes(doc))

    useIsoLayoutEffect(() => {
      if (!open) return undefined
      setThemeAttrs(readHostThemeAttributes(doc))
      const popEl = popoverRef.current
      if (nativePopoverSupported && popEl && typeof popEl.showPopover === 'function') {
        try {
          if (typeof popEl.matches !== 'function' || !popEl.matches(':popover-open')) {
            popEl.showPopover()
          }
        } catch { /* already open or unsupported in mock DOM */ }
      }
      const nextPos = measureAndCompute()
      if (nextPos) setPosition(nextPos)
      return () => {
        if (nativePopoverSupported && popEl && typeof popEl.hidePopover === 'function') {
          try {
            if (typeof popEl.matches !== 'function' || popEl.matches(':popover-open')) {
              popEl.hidePopover()
            }
          } catch { /* already closed */ }
        }
      }
    }, [open, placement, offset, margin, matchAnchorWidth, minWidth, estimatedWidth, estimatedHeight])

    React.useEffect(() => {
      if (!open) return undefined

      let active = true
      let dismissed = false
      let rafId = null
      const stackEntry = { popoverRef, anchorRef }
      activeStack.push(stackEntry)
      const shouldCloseOnTab = typeof closeOnTab === 'boolean' ? closeOnTab : role === 'menu'
      const isTopmost = () => activeStack[activeStack.length - 1] === stackEntry
      const isInsideUpperPopover = (target) => {
        const idx = activeStack.indexOf(stackEntry)
        if (idx < 0) return false
        for (let i = idx + 1; i < activeStack.length; i += 1) {
          const upper = activeStack[i]
          if (elementContains(upper.popoverRef.current, target) || elementContains(upper.anchorRef?.current, target)) {
            return true
          }
        }
        return false
      }
      const isInsideModalDialog = (target) => {
        if (!target || typeof target.closest !== 'function') return false
        try { return target.closest('dialog') !== null } catch { return false }
      }
      const hasOpenModalDialog = () => {
        try { return Boolean(doc?.querySelector?.('dialog[open]')) } catch { return false }
      }
      const closeOnce = (reason) => {
        if (!active || dismissed) return
        dismissed = true
        onCloseRef.current?.(reason)
      }
      const scheduleReposition = () => {
        const apply = () => {
          rafId = null
          if (!active || dismissed) return
          const next = measureAndCompute()
          if (next) setPosition(next)
        }
        if (typeof requestAnimationFrameFn === 'function') {
          if (rafId !== null) return
          rafId = requestAnimationFrameFn(apply)
        } else {
          apply()
        }
      }

      const onPointerDown = (event) => {
        const target = event?.target ?? null
        if (
          elementContains(popoverRef.current, target)
          || elementContains(anchorRef?.current, target)
          || isInsideUpperPopover(target)
          || isInsideModalDialog(target)
        ) {
          return
        }
        closeOnce('outside')
      }

      const onKeyDown = (event) => {
        if (!event) return
        if (event.key === 'Escape') {
          if (hasOpenModalDialog() || !isTopmost()) return
          const target = event.target ?? null
          const targetTag = String(target?.tagName ?? target?.tag ?? '').toUpperCase()
          if ((targetTag === 'INPUT' || targetTag === 'TEXTAREA') && elementContains(popoverRef.current, target)) {
            return
          }
          event.preventDefault?.()
          event.stopPropagation?.()
          closeOnce('escape')
          anchorRef?.current?.focus?.()
          return
        }
        if (event.key === 'Tab') {
          if (shouldCloseOnTab && isTopmost()) {
            closeOnce('tab')
          }
          return
        }
        if (role === 'menu' && isTopmost() && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          const popEl = popoverRef.current
          if (!popEl || typeof popEl.querySelectorAll !== 'function') return
          const items = [...popEl.querySelectorAll('[role="menuitem"], button')]
            .filter((el) => !el.disabled && el.getAttribute?.('aria-disabled') !== 'true')
          if (items.length === 0) return
          event.preventDefault?.()
          const activeEl = doc?.activeElement ?? null
          const currentIdx = items.indexOf(activeEl)
          let nextIdx = 0
          if (event.key === 'Home') nextIdx = 0
          else if (event.key === 'End') nextIdx = items.length - 1
          else if (event.key === 'ArrowDown') nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length
          else if (event.key === 'ArrowUp') nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1
          items[nextIdx]?.focus?.()
        }
      }

      const onResize = () => {
        if (!active || dismissed) return
        setThemeAttrs(readHostThemeAttributes(doc))
        scheduleReposition()
      }

      const onScroll = (event) => {
        const target = event?.target ?? null
        if (target && (elementContains(popoverRef.current, target) || isInsideUpperPopover(target))) return
        if (scrollBehavior === 'close') {
          closeOnce('scroll')
          return
        }
        scheduleReposition()
      }

      doc?.addEventListener?.('pointerdown', onPointerDown, true)
      doc?.addEventListener?.('keydown', onKeyDown, true)
      win?.addEventListener?.('resize', onResize)
      const scrollHost = typeof win?.addEventListener === 'function' ? win : doc
      scrollHost?.addEventListener?.('scroll', onScroll, true)

      return () => {
        active = false
        const idx = activeStack.indexOf(stackEntry)
        if (idx >= 0) activeStack.splice(idx, 1)
        doc?.removeEventListener?.('pointerdown', onPointerDown, true)
        doc?.removeEventListener?.('keydown', onKeyDown, true)
        win?.removeEventListener?.('resize', onResize)
        scrollHost?.removeEventListener?.('scroll', onScroll, true)
      }
    }, [open, role, closeOnTab, scrollBehavior, placement, offset, margin, matchAnchorWidth, minWidth, estimatedWidth, estimatedHeight])

    if (!open) return null

    const livePos = position ?? measureAndCompute()
    const liveTheme = readHostThemeAttributes(doc)
    const activeTheme = liveTheme.theme ?? themeAttrs.theme
    const activeDark = liveTheme.isDark || themeAttrs.isDark

    const mergedStyle = {
      ...(livePos ? {
        top: `${livePos.top}px`,
        left: `${livePos.left}px`,
        maxWidth: `${livePos.maxWidth}px`,
        maxHeight: `${livePos.maxHeight}px`,
        ...(livePos.minWidth > 0 ? { minWidth: `${livePos.minWidth}px` } : {}),
      } : {}),
      ...(style && typeof style === 'object' ? style : {}),
    }

    const popoverProps = {
      ...rest,
      ref: popoverRef,
      role,
      className: ['dsh-td-floating-popover', className].filter(Boolean).join(' '),
      style: mergedStyle,
      'aria-label': ariaLabel,
      'aria-labelledby': ariaLabelledBy,
      'data-td-floating-popover': '',
      'data-placement': livePos?.placement ?? placement,
      'data-phytory-theme': activeTheme,
      ...(activeDark ? { 'data-ds-dark-theme': '' } : {}),
      ...(nativePopoverSupported ? { popover: 'manual' } : {}),
    }

    const element = h('div', popoverProps, children)

    const targetContainer = portalContainer !== undefined
      ? portalContainer
      : (doc?.body && typeof doc.body.appendChild === 'function' ? doc.body : null)
    if (targetContainer && typeof ReactDOM?.createPortal === 'function') {
      return ReactDOM.createPortal(element, targetContainer)
    }
    return element
  }

  return { FloatingPopover }
}
