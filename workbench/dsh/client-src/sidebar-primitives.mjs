/**
 * Injectable Sidebar UI Primitives (`SidebarIcon`, `WorkbenchIcon`,
 * `renderBrandVectorSvg`, and native `<dialog>` `BoundaryConfirmDialog`).
 */

import { tWorkbench as defaultTWorkbench } from './sidebar-locale.mjs'
import { formatActivityLabel } from './sidebar-pure.mjs'

export function createSidebarPrimitives({
  React,
  win = null,
  tWorkbench = defaultTWorkbench,
}) {
  const h = React.createElement

  const SidebarIcon = ({ name = 'canvas', size = 18 }) => {
    const paths = {
      canvas: 'M5 4h4v4H5zM15 15h4v4h-4zM5 15h4v4H5zM7 8v7m2-9h8v9',
      session: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3H3V6a2 2 0 0 1 2-2ZM8 9h8M8 13h5',
      search: 'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
      plus: 'M12 5v14M5 12h14',
      collapse: 'M9 4v16M4 4h16v16H4zM16 9l-3 3 3 3',
      expand: 'M9 4v16M4 4h16v16H4zM13 9l3 3-3 3',
      folder: 'M3 6h7l2 3h9v11H3z',
      tools: 'M4 7h16M4 17h16M8 4v6M16 14v6',
      packs: 'M12 3L4 7.5v9L12 21l8-4.5v-9L12 3ZM4 7.5L12 12l8-4.5M12 12v9',
      chevron: 'M9 5l7 7-7 7',
      arrowLeft: 'M19 12H5m6-6l-6 6 6 6',
      lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
      close: 'M6 6l12 12M18 6L6 18',
    }
    return h(
      'svg',
      {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        'data-td-icon': name,
      },
      h('path', { d: paths[name] ?? paths.canvas }),
    )
  }

  const WorkbenchIcon = ({ size }) => h(
    'svg',
    {
      width: size ?? 16,
      height: size ?? 16,
      viewBox: '0 0 16 16',
      'aria-hidden': 'true',
      'data-dsh-workbench-icon': '',
    },
    h('path', {
      d: 'M3 2h4v4H3zM3 10h4v4H3zM11 10h4v4h-4zM5 6v4m2-6h6v6',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinejoin: 'round',
    }),
  )

  const renderBrandVectorSvg = ({ size, omitTitle, label }) => h(
    'svg',
    {
      className: 'dsh-td-brand-mark-dark',
      width: size,
      height: size,
      viewBox: '0 0 32 32',
      fill: 'none',
      role: 'img',
      'aria-label': label,
      'data-phytory-mark-dark': '',
    },
    !omitTitle ? h('title', null, label) : null,
    h('rect', {
      x: 1,
      y: 1,
      width: 30,
      height: 30,
      rx: 7.5,
      className: 'dsh-td-brand-mark-frame',
    }),
    h('path', {
      d: 'M10.5 24.5V7.5H17a5.5 5.5 0 0 1 0 11H10.5',
      className: 'dsh-td-brand-mark-glyph',
    }),
    h('path', {
      d: 'M11.6 17.4L17.6 11.4',
      className: 'dsh-td-brand-mark-twig',
    }),
    h('path', {
      d: 'M14.2 14.8C12.7 13.5 12.8 11.2 14.3 10.1C15.7 11.3 15.6 13.5 14.2 14.8ZM15.8 13.2C16 11.3 17.5 10 19.3 10.1C19.2 11.9 17.7 13.2 15.8 13.2ZM14.8 15.4C16.3 14.3 18.4 14.4 19.5 15.8C18.1 17 16.1 16.8 14.8 15.4Z',
      className: 'dsh-td-brand-mark-leaf',
    }),
  )

  const BoundaryConfirmDialog = ({
    open,
    titleId,
    bodyId,
    title,
    body,
    items = [],
    confirmLabel,
    cancelLabel = tWorkbench('confirmCancel'),
    confirmTone = 'danger',
    confirmAttr,
    cancelAttr,
    dialogAttr,
    dialogAttrValue = '',
    onConfirm,
    onCancel,
    returnFocusRef = null,
  }) => {
    const dialogRef = React.useRef(null)
    const cancelBtnRef = React.useRef(null)
    const pressedOutsideRef = React.useRef(false)
    const dismissedRef = React.useRef(false)
    const onCancelRef = React.useRef(onCancel)
    onCancelRef.current = onCancel

    const restoreFocus = () => {
      const target = returnFocusRef?.current ?? null
      if (target && typeof target.focus === 'function') {
        target.focus()
      }
    }

    const dismiss = () => {
      if (dismissedRef.current) return
      dismissedRef.current = true
      const dialog = dialogRef.current
      if (dialog?.open && typeof dialog.close === 'function') {
        try { dialog.close() } catch { /* ignore */ }
      }
      onCancelRef.current?.()
      restoreFocus()
    }

    const isPointerOutside = (event, dialog) => {
      if (!dialog || typeof dialog.getBoundingClientRect !== 'function') return false
      if (typeof event?.clientX !== 'number' || typeof event?.clientY !== 'number') return false
      const rect = dialog.getBoundingClientRect()
      if (!rect || (rect.width === 0 && rect.height === 0)) return false
      return (
        event.clientX < rect.left
        || event.clientX > rect.right
        || event.clientY < rect.top
        || event.clientY > rect.bottom
      )
    }

    const hasNativeClosedBy = () => {
      try {
        const ctor = (win ?? globalThis)?.HTMLDialogElement
        return typeof ctor === 'function' && 'closedBy' in ctor.prototype
      } catch {
        return false
      }
    }

    React.useEffect(() => {
      if (!open) return undefined
      dismissedRef.current = false
      pressedOutsideRef.current = false
      const dialog = dialogRef.current
      if (!dialog) return undefined
      if (!dialog.open && typeof dialog.showModal === 'function') {
        try { dialog.showModal() } catch { /* already open */ }
      }
      cancelBtnRef.current?.focus?.()
      return () => {
        if (dialog.open && typeof dialog.close === 'function') {
          try { dialog.close() } catch { /* ignore */ }
        }
      }
    }, [open])

    if (!open) return null

    const activityFallback = tWorkbench('activityFallback')
    return h(
      'dialog',
      {
        ref: dialogRef,
        className: 'dsh-td-confirm-dialog',
        closedby: 'any',
        'aria-labelledby': titleId,
        'aria-describedby': bodyId,
        ...(dialogAttr ? { [dialogAttr]: dialogAttrValue } : {}),
        onCancel: (event) => {
          event.preventDefault?.()
          dismiss()
        },
        onClose: () => {
          if (!dismissedRef.current) dismiss()
        },
        onPointerDown: (event) => {
          if (hasNativeClosedBy()) return
          const dialog = dialogRef.current
          pressedOutsideRef.current = event.target === dialog && isPointerOutside(event, dialog)
        },
        onPointerUp: (event) => {
          if (hasNativeClosedBy()) return
          const dialog = dialogRef.current
          const wasOutside = pressedOutsideRef.current
          pressedOutsideRef.current = false
          if (wasOutside && event.target === dialog && isPointerOutside(event, dialog)) {
            dismiss()
          }
        },
      },
      h('h2', { id: titleId, className: 'dsh-td-confirm-title' }, title),
      h('p', { id: bodyId, className: 'dsh-td-confirm-body' }, body),
      items.length > 0
        ? h(
          'ul',
          { className: 'dsh-td-confirm-list' },
          items.map((entry, index) => h('li', { key: index }, formatActivityLabel(entry, { fallback: activityFallback }))),
        )
        : null,
      h(
        'div',
        { className: 'dsh-td-confirm-actions' },
        h(
          'button',
          {
            ref: cancelBtnRef,
            type: 'button',
            autoFocus: true,
            className: 'dsh-td-confirm-btn',
            ...(cancelAttr ? { [cancelAttr]: '' } : {}),
            onClick: dismiss,
          },
          cancelLabel,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-td-confirm-btn' + (confirmTone === 'danger' ? ' is-danger' : ' is-primary'),
            ...(confirmAttr ? { [confirmAttr]: '' } : {}),
            onClick: () => {
              dismissedRef.current = true
              const dialog = dialogRef.current
              if (dialog?.open && typeof dialog.close === 'function') {
                try { dialog.close() } catch { /* ignore */ }
              }
              onConfirm?.()
            },
          },
          confirmLabel,
        ),
      ),
    )
  }

  return {
    SidebarIcon,
    WorkbenchIcon,
    renderBrandVectorSvg,
    BoundaryConfirmDialog,
  }
}
